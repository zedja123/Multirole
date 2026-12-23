# The server with the core of MASQPro, its Lua files and the settings for the VPS.
#
#   docker build -f util/vps/Dockerfile --build-context masqpro=<MASQPro> -t masqpro-server .
#
# Ubuntu instead of the Alpine of the main Dockerfile: that one follows alpine:edge, where the
# packages it needs were renamed, and an LTS release gives security updates without such changes.
FROM ubuntu:24.04 AS base
RUN apt-get update -q && \
	DEBIAN_FRONTEND=noninteractive apt-get install -q -y --no-install-recommends \
		ca-certificates curl libboost-filesystem1.83.0 libfmt9 libgit2-1.7 libsqlite3-0 libssl3t64 libtcmalloc-minimal4t64 && \
	rm -rf /var/lib/apt/lists/*

FROM base AS build
RUN apt-get update -q && \
	DEBIAN_FRONTEND=noninteractive apt-get install -q -y --no-install-recommends \
		g++ git libboost-dev libboost-filesystem-dev libfmt-dev libgit2-dev libgoogle-perftools-dev libsqlite3-dev libssl-dev \
		make meson ninja-build pkgconf
WORKDIR /src
COPY src ./src/
COPY meson.build meson_options.txt ./
RUN meson setup build -Doptimization=3 -Ddebug=true -Db_lto=true -Db_pie=true -Duse_tcmalloc=enabled && \
	meson compile -C build
COPY --from=masqpro ocgcore ./ocgcore/
COPY util/vps/core.mk ./
# The server reads the core from a git repository, like the cards and the ban lists.
RUN make -f core.mk -j"$(nproc)" && \
	mkdir /bin-repo && cp libocgcore.so /bin-repo && \
	for f in seats.lua seat_rules.lua; do if [ -f "ocgcore/$f" ]; then cp "ocgcore/$f" /bin-repo; fi; done && \
	cd /bin-repo && git init -q && git add . && \
	git -c user.name=masqpro -c user.email=masqpro@localhost commit -qm "Core"

FROM base
WORKDIR /multirole
COPY --from=build /src/build/hornet /src/build/multirole ./
COPY --from=build /bin-repo ./bin-repo
COPY util/vps/config.json ./
RUN mkdir replays room-logs sync tmp
EXPOSE 7911 7922
# Without area-zero.sh: when Docker stops the container, the server takes no new rooms and
# ends after the last duel.
# Each room needs several open files, and the usual limit of 1024 is low.
CMD [ "bash", "-c", "ulimit -Sn 65536 2>/dev/null || ulimit -Sn hard; exec ./multirole" ]
