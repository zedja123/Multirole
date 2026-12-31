# decklight as the player of the bots in online rooms. See README.md.
#
#   docker build -t masqpro-bots bots
FROM rust:1.97-trixie AS build
# decklight 0.4.0 with matches in rooms: side deck times, what a match showed so far, and side plans.
ARG DECKLIGHT=04c5c72
# How a bot counts a Deck that the rules refill (https://github.com/zedja123/decklight/pull/4).
ARG REFILLS=6ea2e2887a6bf4a7077bddaf92772a88ad9a2597
ARG REPOSITORY=https://github.com/zedja123/decklight
RUN git clone -q "$REPOSITORY" /src && cd /src && git checkout -q "$DECKLIGHT" && \
	git submodule update -q --init --depth 1 third_party/ygopro-core third_party/ygopro-core-rust && \
	apt-get update -q && apt-get install -qy --no-install-recommends cmake
WORKDIR /src
RUN bash scripts/release/fetch_release.sh && bash scripts/dev/patch_core.sh
COPY decklight.patch /
RUN git fetch -q origin "$REFILLS" && \
	git diff "$REFILLS~2" "$REFILLS" -- rust/crates/decklight-view rust/crates/decklight-edopro/src/client.rs \
		rust/crates/decklight-tools/src/bin/product_join.rs | git apply && \
	git apply /decklight.patch && cd rust && \
	cargo build --release --locked -p decklight-tools --features dyn-rust-core --bin product_join
# The second engine, in which the search repeats the duel, because the patch changes it too. 7 minutes with 4 processors and 16 GB.
# Its scripts are in Rust: those of our custom cards are translations. play.py leaves out the cards that changed since.
ARG CUSTOM_CARDS=03bc6d8c59105e6704704bc20fbc12926c35b5e0
RUN git init -q /custom && git -C /custom fetch -q --depth 1 https://github.com/zedja123/ZedjaCustomCards "$CUSTOM_CARDS" && \
	git -C /custom checkout -q FETCH_HEAD && cp /custom/rust/c*.rs third_party/ygopro-core-rust/ygo-cards/src/cards/
RUN bash scripts/dev/fetch_highs.sh && \
	FULL=1 OUT_DIR=/core CARGO_BUILD_JOBS=2 CARGO_PROFILE_RELEASE_BELIEF_DEBUG=0 bash scripts/dev/build_rust_core.sh
RUN mkdir -p /decklight/nets && cd /decklight && \
	cp /src/rust/target/release/product_join /core/libocgcore_rs.so /src/build/rust/libygoenv_capi_rs.so ./ && \
	strip product_join *.so && echo "$DECKLIGHT $REFILLS" >VERSION && \
	cp /custom/rust/ports.json /src/config/wsp/s1_lookup.json /src/LICENSE /src/NOTICE ./ && \
	cp -r /src/third_party/tsoj-belief/lua_fixes lua_fixes && \
	cp -r /src/data/cache/wsp_prior/public prior && \
	cp -r /src/data/cache/onnx/ppoB40 nets/base

FROM python:3.13-slim-trixie AS data
RUN pip install -q --no-cache-dir onnxruntime==1.31.1 onnx==1.24.0
COPY --from=build /decklight /decklight
COPY --from=build /src/data/cards/emb/qwen3-0.6b-d512.npz /official.npz
COPY wiccanthrope.tar.xz custom_texts.npz join_cards.py compress_policy.py /
# The trained parts replace those of the usual bot.
RUN cp -r /decklight/nets/base /decklight/nets/wiccanthrope && \
	python -c "import tarfile; tarfile.open('/wiccanthrope.tar.xz').extractall('/decklight/nets/wiccanthrope', filter='data')" && \
	mv /decklight/nets/wiccanthrope/cards.npz /custom.npz && \
	python /join_cards.py /official.npz /custom.npz /custom_texts.npz /decklight/cards.npz && \
	cp /usr/local/lib/python3.13/site-packages/onnxruntime/capi/libonnxruntime.so.1.31.1 /decklight/libonnxruntime.so
COPY custom_onnx /decklight/nets/base
RUN python /compress_policy.py /decklight/nets/*/policy.onnx

FROM python:3.13-slim-trixie
# For install_model.py, which prepares models on the machine that plays.
RUN pip install -q --no-cache-dir onnxruntime==1.31.1 onnx==1.24.0
COPY --from=data /decklight /decklight
WORKDIR /bots
COPY play.py one_opponent.py install_model.py compress_policy.py bots.json decklight.patch ./
COPY decks decks
EXPOSE 8090
CMD ["python", "-u", "play.py"]
