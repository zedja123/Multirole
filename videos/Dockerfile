# Makes videos of replays with the MASQPro client. See README.md.
#
#   docker build --build-context masqpro=<MASQPro> -t masqpro-videos videos
#
# Compiled as in installers.yml of MASQPro, where the same steps make the Linux version for players.
FROM ubuntu:18.04 AS build
RUN apt-get update -q && apt-get install -qy sudo g++ build-essential curl p7zip-full zip git ca-certificates xz-utils >/dev/null
COPY --from=masqpro . /src
WORKDIR /src
ENV TRAVIS_OS_NAME=linux ARCH=x64 PREMAKE_VERSION=5.0.0-beta1 VCPKG_ROOT=/src/vcpkg STATIC_CORE=1 BUILD_CONFIG=release NO_UPDATES=1 \
	VCPKG_CACHE_7Z_URL=https://github.com/edo9300/edopro-vcpkg-cache/releases/download/20260628/installed_x64-linux.7z
RUN ./travis/install-premake5.sh && ./travis/dependencies.sh && ./travis/build.sh && \
	strip --strip-unneeded -o /MASQPro bin/x64/release/MASQPro

# Pictures, fonts, sound effects and the skin come from the package for players.
FROM ubuntu:24.04 AS game
ARG RELEASE=1.0.21
ARG SHA256=fbffea8f9443e5a81bc1340e684eafaa76ac4f819212683a8d891efd3699f58c
ADD --checksum=sha256:${SHA256} https://github.com/zedja123/MASQPro/releases/download/${RELEASE}/MASQPro-linux.deb /masqpro.deb
RUN dpkg-deb -x /masqpro.deb /deb && mkdir /game && cd /deb/usr/lib/masqpro/game && \
	cp -r cacert.pem config fonts lflists skin textures /game/ && mkdir /game/sound && cp sound/*.wav sound/CREDITS.md /game/sound/ && rm -f /game/config/user_configs.json
COPY system.conf configs.json /game/config/
COPY --from=build /MASQPro /game/

FROM ubuntu:24.04
RUN apt-get update -q && \
	DEBIAN_FRONTEND=noninteractive apt-get install -q -y --no-install-recommends \
		ca-certificates ffmpeg libgl1 libgl1-mesa-dri python3 xvfb && \
	rm -rf /var/lib/apt/lists/*
COPY --from=game /game /game
COPY videos.py /
EXPOSE 8091
CMD ["python3", "-u", "/videos.py"]
