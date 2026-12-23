#!/bin/bash

# setup.sh - Prepares a VPS to host Multirole and to be managed with Claude Code
# ==============================================================================
#
# Usage, as root on Ubuntu 24.04 with Docker's own packages (docker-ce):
#
#   bash setup.sh          Prepares everything. Safe to run again.
#   bash setup.sh check    Shows what runs on the machine, changes nothing.
#   bash setup.sh web      Lets that user open ports 80 and 443, for the sign-in
#                          page. "masqpro web" does the rest.
#   bash setup.sh remove   Removes everything that this script added, including
#                          the servers, replays and backups of the user below.
#
# What it adds:
#   - The user "masqpro": no password, no sudo, not in the "docker" group.
#   - A rootless Docker for that user only. The Docker of the system, and what
#     runs in it, are left alone.
#   - Claude Code for that user, kept running as a service of the user.
#   - Firewall rules for the ports of the game, only if ufw is active.
#
# See README.md in this folder.

set -euo pipefail

readonly SRV_USER=masqpro
readonly SRV_HOME=/home/$SRV_USER
readonly SELF=/usr/local/sbin/masqpro-setup
readonly STATE=/var/lib/masqpro-setup
readonly MODULES=/etc/modules-load.d/masqpro.conf
readonly SERVICE=masqpro-claude.service
readonly WEB_PORTS=/etc/sysctl.d/60-masqpro-web.conf

# Rooms and room list: live server, then test server.
readonly PORTS=(7911 7922 7921 7932)

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mStopped:\033[0m %s\n' "$*" >&2; exit 1; }

# Runs a command as the user, connected to the user's own systemd.
as_user() {
	local uid
	uid=$(id -u "$SRV_USER")
	(cd "$SRV_HOME" && runuser -u "$SRV_USER" -- env \
		HOME="$SRV_HOME" USER="$SRV_USER" LOGNAME="$SRV_USER" SHELL=/bin/bash \
		PATH="$SRV_HOME/.local/bin:/usr/local/bin:/usr/bin:/bin" \
		XDG_RUNTIME_DIR="/run/user/$uid" \
		DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" \
		"$@")
}

ufw_active() { command -v ufw >/dev/null && ufw status | grep '^Status: active' >/dev/null; }

show_machine() {
	say "What this machine has"
	free -h | sed -n '1,3p'
	df -h / | tail -n 1 | awk '{print "Disk: " $4 " free of " $2}'
	say "Containers already here"
	if command -v docker >/dev/null; then
		docker ps -a --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}' || true
	else
		echo "Docker is not installed."
	fi
	say "Programs that listen for connections"
	ss -Hltnp | awk '{print $4 "  " $6}' | sort -u
}

check_ports() {
	local port taken=()
	for port in "${PORTS[@]}"; do
		if [[ -n $(ss -Hltn "sport = :$port") ]]; then taken+=("$port"); fi
	done
	((${#taken[@]} == 0)) || die "these ports are in use: ${taken[*]}. Nothing was changed. Send this screen to Claude."
}

check_machine() {
	# shellcheck source=/dev/null
	. /etc/os-release
	[[ ${ID:-} == ubuntu && ${VERSION_ID:-} == 24.04 ]] || die "this script was made for Ubuntu 24.04, and this is ${PRETTY_NAME:-unknown}."
	[[ $(uname -m) == x86_64 ]] || die "the server only runs on x86_64, and this is $(uname -m)."
	[[ -d /run/systemd/system ]] || die "systemd is not running."
	dpkg-query -W -f='${Status}' docker-ce 2>/dev/null | grep 'ok installed' >/dev/null ||
		die "Docker's own package (docker-ce) is not installed. Nothing was changed. Send this screen to Claude."
	if id "$SRV_USER" &>/dev/null && [[ ! -d $STATE ]]; then
		die "a user called $SRV_USER already exists and was not made by this script."
	fi
}

install_packages() {
	say "Installing packages"
	local missing=() pkg
	for pkg in curl dbus-user-session docker-ce-rootless-extras git slirp4netns tmux uidmap; do
		dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null | grep 'ok installed' >/dev/null || missing+=("$pkg")
	done
	((${#missing[@]})) || return 0
	# NEEDRESTART_SUSPEND: do not restart services of the machine on the way.
	export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
	if ! { apt-get update -qq && apt-get install -qq -y --no-upgrade --no-install-recommends "${missing[@]}"; } >"$STATE/apt.log" 2>&1; then
		tail -n 20 "$STATE/apt.log"
		die "the packages could not be installed."
	fi
	printf '%s\n' "${missing[@]}" >>"$STATE/packages"
}

create_user() {
	say "Creating the user $SRV_USER"
	id "$SRV_USER" &>/dev/null || useradd --create-home --shell /bin/bash "$SRV_USER"
	chmod 700 "$SRV_HOME"
	loginctl enable-linger "$SRV_USER"
	local uid i
	uid=$(id -u "$SRV_USER")
	for ((i = 0; i < 30; i++)); do
		[[ -S /run/user/$uid/bus ]] && return 0
		sleep 1
	done
	die "the session of the user $SRV_USER did not start."
}

install_docker() {
	say "Starting a separate Docker for $SRV_USER"
	# Needed for the server to see the address of each player.
	printf 'br_netfilter\nnf_tables\n' >"$MODULES"
	modprobe -a br_netfilter nf_tables 2>/dev/null || true
	as_user mkdir -p .config/docker
	if [[ ! -e $SRV_HOME/.config/docker/daemon.json ]]; then
		as_user tee .config/docker/daemon.json >/dev/null <<-'JSON'
			{
				"userland-proxy": false,
				"log-driver": "json-file",
				"log-opts": { "max-size": "10m", "max-file": "5" }
			}
		JSON
	fi
	# After several failed starts, systemd refuses to try again without this.
	as_user systemctl --user reset-failed docker.service 2>/dev/null || true
	if ! as_user dockerd-rootless-setuptool.sh install >"$STATE/docker.log" 2>&1; then
		tail -n 20 "$STATE/docker.log"
		die "the separate Docker could not be installed."
	fi
	as_user systemctl --user is-active --quiet docker || die "the separate Docker did not start."
}

install_claude() {
	say "Installing Claude Code"
	if ! as_user test -x .local/bin/claude; then
		as_user bash -o pipefail -c 'curl -fsSL https://claude.ai/install.sh | bash'
	fi
	as_user mkdir -p server .config/systemd/user
	# tmux gives it a terminal, and the loop starts it again after a failure.
	as_user tee .config/systemd/user/$SERVICE >/dev/null <<-'UNIT'
		[Unit]
		Description=Claude Code Remote Control
		StartLimitIntervalSec=0

		[Service]
		Type=forking
		WorkingDirectory=%h/server
		Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
		ExecStart=/usr/bin/tmux -L claude new-session -d -s claude "while :; do claude remote-control --name 'MASQPro VPS' --spawn same-dir; sleep 30; done"
		ExecStop=/usr/bin/tmux -L claude kill-server
		Restart=always
		RestartSec=30

		[Install]
		WantedBy=default.target
	UNIT
	as_user systemctl --user daemon-reload
}

# open_ports <port>...
open_ports() {
	if ! ufw_active; then
		say "The ufw firewall is off: no rule is needed here"
		return 0
	fi
	say "Opening the ports: $*"
	local port
	for port in "$@"; do
		if ! grep -qx "$port" "$STATE/ports" 2>/dev/null && ! ufw show added | grep -E "^ufw allow $port(/tcp)?( |$)" >/dev/null; then
			ufw allow "$port/tcp" comment 'MASQPro'
			echo "$port" >>"$STATE/ports"
		fi
	done
}

connect() {
	if ! as_user claude auth status &>/dev/null; then
		say "Sign in to Claude: open the link below in your browser, then paste the code here"
		as_user claude auth login
		as_user claude auth status &>/dev/null || die "the sign-in did not finish. Run: sudo masqpro-setup"
	fi
	as_user systemctl --user enable "$SERVICE"
	as_user systemctl --user is-active --quiet "$SERVICE" || as_user systemctl --user start "$SERVICE"
	say "Last step"
	echo "The next screen may ask two questions: answer y to both."
	echo "When it says that it is connected, close this window. It keeps running."
	read -r -p "Press Enter to continue. "
	as_user env TERM="${TERM:-xterm}" tmux -L claude attach -t claude
}

setup() {
	[[ -t 0 && -t 1 ]] || die "run it in a terminal, because the sign-in needs your answers."
	check_machine
	show_machine
	# On a second run, the ports may be in use by the servers of this user.
	[[ -d $STATE ]] || check_ports
	mkdir -p "$STATE"
	[[ $(realpath "$0") == "$SELF" ]] || install -m 755 "$0" "$SELF"
	install_packages
	create_user
	install_docker
	open_ports "${PORTS[@]}"
	install_claude
	connect
}

# Lets the user open the ports of a website, for the sign-in page. "masqpro web" does the rest.
web() {
	id "$SRV_USER" &>/dev/null || die "run the setup first: sudo masqpro-setup"
	local port
	for port in 80 443; do
		if ss -Hltn "sport = :$port" | grep . >/dev/null && ! [[ -f $WEB_PORTS ]]; then
			die "port $port is already in use on this machine. Nothing was changed."
		fi
	done
	mkdir -p "$STATE"
	echo "net.ipv4.ip_unprivileged_port_start = 80" >"$WEB_PORTS"
	sysctl -q -p "$WEB_PORTS"
	open_ports 80 443
	say "Ports 80 and 443 can be used now"
}

remove() {
	[[ -d $STATE ]] || die "there is nothing to remove."
	echo "This deletes the user $SRV_USER with its servers, settings, replays and backups."
	local answer
	read -r -p "Type REMOVE to continue: " answer
	[[ $answer == REMOVE ]] || die "nothing was changed."
	if id "$SRV_USER" &>/dev/null; then
		as_user systemctl --user disable --now "$SERVICE" || true
		as_user claude auth logout || true
		as_user systemctl --user stop docker || true
		loginctl disable-linger "$SRV_USER" || true
		loginctl terminate-user "$SRV_USER" || true
		systemctl stop "user@$(id -u "$SRV_USER").service" || true
		userdel --remove "$SRV_USER"
	fi
	if [[ -f $STATE/ports ]] && command -v ufw >/dev/null; then
		local port
		while read -r port; do ufw delete allow "$port/tcp" || true; done <"$STATE/ports"
	fi
	rm -f "$MODULES"
	if [[ -f $WEB_PORTS ]]; then
		rm -f "$WEB_PORTS"
		sysctl -q net.ipv4.ip_unprivileged_port_start=1024
	fi
	if [[ -f $STATE/packages ]]; then
		echo "Packages that this script installed, left in place: $(sort -u "$STATE/packages" | xargs)"
	fi
	rm -rf "$STATE" "$SELF"
	say "Removed"
}

[[ $EUID -eq 0 ]] || die "run it as root: sudo bash $0"
case ${1:-setup} in
	setup) setup ;;
	check) show_machine ;;
	web) web ;;
	remove) remove ;;
	*) die "unknown option: $1" ;;
esac
