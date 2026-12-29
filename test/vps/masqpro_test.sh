#!/bin/bash

# Tests util/vps/masqpro with stand-ins for the server, the accounts service and Discord. Needs Docker and Python,
# and the ports of the test server (7921, 7932) free. Refuses to run where a real test server exists.

set -euo pipefail
cd "$(dirname "$0")"

docker container inspect masqpro-test masqpro-live &>/dev/null && { echo "A real server exists here."; exit 1; }
MASQPRO_ROOT=$(mktemp -d)
export MASQPRO_ROOT MASQPRO_DISCORD_API=http://127.0.0.1:8199 no_proxy=127.0.0.1,localhost
export DOCKER_HOST=${DOCKER_HOST:-unix:///var/run/docker.sock}
python3 fake/discord.py 8199 &
discord=$!
cleanup() {
	kill "$discord"
	docker rm -f masqpro-web masqpro-test masqpro-test-service masqpro-test-bots masqpro-test-videos &>/dev/null || true
	docker network rm masqpro-test masqpro-test-videos &>/dev/null || true
	rm -rf "$MASQPRO_ROOT"
}
trap cleanup EXIT

m() { bash ../../util/vps/masqpro "$@"; }
secrets() { printf '%s\n' "$2" "$3" | m secrets "$1" 2>&1; }
dir=$MASQPRO_ROOT/test
count=0
# check <what> <text that the output must have> <command...>
check() {
	local what=$1 want=$2 got
	shift 2
	got=$("$@" 2>&1) || true
	if [[ $got != *"$want"* ]]; then
		printf 'FAILED: %s\nWanted: %s\nGot: %s\n' "$what" "$want" "$got"
		exit 1
	fi
	count=$((count + 1))
	echo "ok: $what"
}

for tag in v1 v2; do
	for part in server service bots videos; do
		docker build -q --target "$part" -t "fake/masqpro-$part:$tag" fake >/dev/null
	done
done
docker build -q --target server -t fake/masqpro-server:alone fake >/dev/null

check "server without secrets" "The test server is running." m update test fake/masqpro-server:v1
check "no bots without the service" "need the accounts service" m bots test 2
check "no service without secrets" "No such" docker container inspect masqpro-test-service

check "nothing saved yet" "no saved value" secrets test "" ""
check "refused token" "refused the bot token" secrets test wrong secret1
check "token of another application" "another Discord application" secrets test other secret1
check "token with other characters" "characters" secrets test 'a"b' secret1
check "nothing was written" "No such file" ls "$dir/service.env"
check "good token, pasted with spaces" "are saved" secrets test $' good.tok-en_1 \r' secret1
check "only the owner reads it" "600" stat -c %a "$dir/service.env"
check "the same bot on both servers" "already uses this bot" secrets live good.tok-en_1 secret1
echo PUBLIC_URL=https://example.org >>"$dir/service.env"
check "Enter keeps the token" "are saved" secrets test "" secret2
check "other settings stay" $'PUBLIC_URL=https://example.org\nDISCORD_APP_ID=1523725249252687953\nDISCORD_BOT_TOKEN=good.tok-en_1\nDISCORD_CLIENT_SECRET=secret2' \
	cat "$dir/service.env"

check "settings from before the service" 'no "matchApi" part' m restart test
echo '{"matchApi": {}}' >"$dir/config.json"
check "restart starts the service" "accounts service of the test server is running" m restart test
check "no warning with the right settings" "clean" bash -c \
	'bash ../../util/vps/masqpro restart test 2>&1 | grep matchApi || echo clean'
check "they reach each other with one key" "same key" curl -s --max-time 5 http://127.0.0.1:7921
check "status" "accounts service: memory" m status
check "no secret in docker inspect" "clean" bash -c \
	'docker inspect masqpro-test masqpro-test-service | grep -qE "good.tok|secret2" || echo clean'
check "the service has no open port" "[]" bash -c \
	'docker inspect -f "{{json .HostConfig.PortBindings}}" masqpro-test-service | sed "s/{}/[]/; s/null/[]/"'
check "logs of the service" "" m logs test service

check "no bots at first" "clean" bash -c 'docker inspect masqpro-test-service | grep BOTS_URL || echo clean'
check "how many bots" "from 1 to 9" m bots test many
echo sky >"$dir/sync/card"
check "bots" "are running, 3 at once" m bots test 3
sleep 1
check "they have the cards of the server" "sky, 3 bots" m logs test bots
check "the service knows them" "BOTS_URL=http://bots:8090" docker inspect -f '{{.Config.Env}}' masqpro-test-service
check "status of the bots" "bots: memory" m status

check "no videos at first" "clean" bash -c 'docker inspect masqpro-test-service | grep VIDEOS_URL || echo clean'
check "videos" "videos of the test server are running" m videos test on
sleep 1
check "videos have the cards" "sky" m logs test videos
check "the service knows them and reaches them" "videos answer" docker exec masqpro-test-service wget -qO- http://videos:8091
check "the videos don't reach the server" "no server" docker exec masqpro-test-videos sh -c 'wget -T 3 -qO- http://server:7980 || echo no server'
check "status of the videos" "videos: memory" m status

check "backup" "Saved" m backup
check "only the owner reads the copies" "700 600" bash -c \
	'echo $(stat -c %a "$MASQPRO_ROOT/backups" "$MASQPRO_ROOT"/backups/*.tar.gz)'
files=$(tar tzf "$MASQPRO_ROOT"/backups/*.tar.gz)
check "the copy has the accounts" "test/accounts/backup.db" echo "$files"
for name in 2020-01-0{1,2,3,4}-{070000,080000}; do touch "$MASQPRO_ROOT/backups/$name.tar.gz"; done
sleep 1 # The names have seconds.
MASQPRO_KEEP_BACKUPS=3 m backup >/dev/null
# The last 3 are the two of today and the last of the 4th. The last 3 days are today, the 4th and the 3rd.
check "old copies go, one of each day stays" "2020-01-03-080000.tar.gz 2020-01-04-080000.tar.gz 2" bash -c \
	'cd "$MASQPRO_ROOT/backups"; echo 2020* $(ls | grep -vc ^2020)'
check "no repository yet" "Say which repository" m offsite
git init -q --bare -b main "$MASQPRO_ROOT/remote.git"
sent() { git -C "$MASQPRO_ROOT/remote.git" ls-tree --name-only main; }
check "the first copies go to the repository" "The repository has 3 days" m offsite "$MASQPRO_ROOT/remote.git"
check "the last copy of each day" "2020-01-03-080000.tar.gz
2020-01-04-080000.tar.gz" sent
# As on a new server: the older copies are only in the repository.
rm "$MASQPRO_ROOT"/backups/2020*
check "again, without a name" "The repository has 3 days" m offsite
check "a new server does not delete the old copies" "2020-01-03-080000.tar.gz" sent
MASQPRO_KEEP_BACKUPS=2 m offsite >/dev/null
check "days that are too old go" "2020-01-04-080000.tar.gz 2 1" bash -c \
	'cd "$MASQPRO_ROOT/remote.git"; echo $(git ls-tree --name-only main | head -1) $(git ls-tree --name-only main | wc -l) $(git rev-list --count main)'
mkdir "$MASQPRO_ROOT/again"
git -C "$MASQPRO_ROOT/remote.git" show "main:$(sent | tail -1)" | tar xz -C "$MASQPRO_ROOT/again"
check "a copy comes back" "config.json" ls "$MASQPRO_ROOT/again/test"
check "a repository that can't be read" "Nothing was sent" m offsite "$MASQPRO_ROOT/nothing.git"
rm "$MASQPRO_ROOT/offsite"
check "the copy has no secret or key" "clean" bash -c "grep -E 'service.env|\\.key|accounts.db' <<<'$files' || echo clean"

check "update changes both" "accounts service of the test server is running" m update test fake/masqpro-server:v2
check "the service has the new version" "masqpro-service:v2" docker inspect -f '{{.Config.Image}}' masqpro-test-service
check "the bots too" "masqpro-bots:v2" docker inspect -f '{{.Config.Image}}' masqpro-test-bots
check "a version without a service changes nothing" "masqpro-service:v2" bash -c \
	'bash ../../util/vps/masqpro update test fake/masqpro-server:alone &>/dev/null; docker ps --format "{{.Image}}"'
check "back changes both" "accounts service of the test server is running" m back test
check "the service has the old version" "masqpro-service:v1" docker inspect -f '{{.Config.Image}}' masqpro-test-service

check "the videos too" "masqpro-videos:v1" docker inspect -f '{{.Config.Image}}' masqpro-test-videos
check "videos off" "makes no videos" m videos test off
check "the service forgets the videos" "clean" bash -c 'docker inspect masqpro-test-service masqpro-test-videos 2>/dev/null | grep -i videos_url || echo clean'

check "bots off" "has no bots" m bots test off
check "the service forgets them" "clean" bash -c 'docker inspect masqpro-test-service masqpro-test-bots 2>/dev/null | grep -i bots || echo clean'

m stop test >/dev/null
echo fake/masqpro-server:alone >"$dir/image"
check "going back to a version without a service" "or this version has none" m start test
check "that server runs" "test: running" m status
m stop test >/dev/null
echo fake/masqpro-server:v1 >"$dir/image"
echo BREAK=1 >>"$dir/service.env"
check "a broken service is reported" "Duels work without it" m start test
check "and the server still runs" "test: running" m status
check "status says that it is missing" "accounts service: STOPPED" m status
check "stop" "The test server stopped." m stop test


# The website, with a certificate that Caddy makes for "localhost".
if (($(</proc/sys/net/ipv4/ip_unprivileged_port_start) > 80)); then
	check "ports 80 and 443 closed for the user" "masqpro-setup web" m web test localhost
else
	export MASQPRO_CURL_CA=$MASQPRO_ROOT/web/data/caddy/pki/authorities/local/root.crt
	sed -i /BREAK/d "$dir/service.env"
	m start test >/dev/null
	check "a wrong domain" "Say which domain" m web test "a b"
	check "web address" "https://localhost works" m web test localhost
	m restart test >/dev/null
	check "the service gets its address" "PUBLIC_URL=https://localhost" docker inspect -f '{{.Config.Env}}' masqpro-test-service
	check "the service gets the port of the players" "GAME_PORT=7921" docker inspect -f '{{.Config.Env}}' masqpro-test-service
	check "the service answers there" "ok" curl -s --cacert "$MASQPRO_CURL_CA" https://localhost/v1/me
	echo picture >"$MASQPRO_ROOT/cards/images/1.jpg"
	echo list >"$MASQPRO_ROOT/cards/images/done.json"
	check "card images" "picture" curl -s --cacert "$MASQPRO_CURL_CA" https://localhost/cards/1.jpg
	echo app >"$MASQPRO_ROOT/download/app.apk"
	echo notes >"$MASQPRO_ROOT/download/notes.txt"
	check "download" "app" curl -s --cacert "$MASQPRO_CURL_CA" https://localhost/download/app.apk
	check "download as an Android app" "vnd.android.package-archive" curl -s -o /dev/null -w '%{content_type}' --cacert "$MASQPRO_CURL_CA" https://localhost/download/app.apk
	for file in app.deb app.AppImage app.dmg app.ipa; do
		echo "$file" >"$MASQPRO_ROOT/download/$file"
		check "download $file" "$file" curl -s --cacert "$MASQPRO_CURL_CA" "https://localhost/download/$file"
	done
	curl -s -o /dev/null -r 1- -A secret-agent --cacert "$MASQPRO_CURL_CA" https://localhost/download/app.apk
	check "http leads to https" "308 https://localhost/v1/me?a=1" curl -s -o /dev/null -A secret-agent -w '%{http_code} %{redirect_url}' "http://localhost/v1/me?a=1"
	docker stop -t 1 masqpro-test-service >/dev/null
	check "the service is away" "502" curl -s -o /dev/null -A secret-agent -w '%{http_code}' --cacert "$MASQPRO_CURL_CA" "https://localhost/v1/me?code=secret-code"
	docker start masqpro-test-service >/dev/null
	sleep 1
	check "that failure is in the log" "http.log.error" docker logs masqpro-web
	check "downloads are in the log" '"range":"bytes=1-"' docker logs masqpro-web
	check "the log has no visitor and no other page" "0" bash -c "docker logs masqpro-web 2>&1 | grep -cE 'secret-agent|secret-code|remote_ip|client_ip|\"uri\":\"/(v1|cards)' || true"
	check "no HTTP/3, whose port is closed" "0" bash -c 'curl -sI --cacert "$MASQPRO_CURL_CA" https://localhost/download/app.apk | grep -ci alt-svc || true'
	check "nothing else in download" "404" curl -s -o /dev/null -w '%{http_code}' --cacert "$MASQPRO_CURL_CA" https://localhost/download/notes.txt
	for file in 2.jpg done.json ""; do
		check "nothing else in cards: '$file'" "404" curl -s -o /dev/null -w '%{http_code}' --cacert "$MASQPRO_CURL_CA" "https://localhost/cards/$file"
	done
	check "status shows the address" "web: running, https://localhost" m status
	check "web stop" "The web address is off" m web stop
	m stop test >/dev/null
fi

echo "All $count checks passed."
