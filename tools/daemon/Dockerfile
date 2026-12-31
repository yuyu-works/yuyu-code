# The Yuyu Code daemon in a container, built from the package of a published release:
#
#   docker build --build-arg VERSION=0.1.6 -f tools/daemon/Dockerfile tools/daemon
#
# Build the image manually once the daemon package and its checksums are available.
# The build verifies the package before unpacking it. Set RELEASES_URL to use another
# download source with the same layout as GitHub releases.

FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS package
ARG VERSION
ARG TARGETARCH
ARG RELEASES_URL=https://github.com/yuyu-works/yuyu-code/releases
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /download
RUN set -eu; \
  test -n "$VERSION" || { echo 'Set --build-arg VERSION=<release>, such as 0.1.6' >&2; exit 1; }; \
  case "${TARGETARCH:-}" in \
    amd64) arch=x64 ;; \
    arm64) arch=arm64 ;; \
    *) echo "The daemon has no package for '${TARGETARCH:-}'; build with BuildKit" >&2; exit 1 ;; \
  esac; \
  file="yuyu-daemon-linux-$arch.tar.gz"; \
  from="$RELEASES_URL/download/v$VERSION"; \
  curl -fsSL --retry 3 -o "$file" "$from/$file"; \
  curl -fsSL --retry 3 -o sums "$from/yuyu-daemon-sha256sums.txt"; \
  expected="$(awk -v name="$file" '$2 == name || $2 == "*" name { print $1; exit }' sums)"; \
  test -n "$expected" || { echo "The checksums list no $file" >&2; exit 1; }; \
  echo "$expected  $file" | sha256sum -c -; \
  mkdir /opt/yuyu-code; \
  tar -xzf "$file" -C /opt/yuyu-code --strip-components=1

# The base brings the Node.js and npm that the agents' installs run on, and glibc, which the
# daemon needs; git and ps are what its Git features and process control run.
FROM node:24-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates curl git openssh-client procps ripgrep tini \
  && rm -rf /var/lib/apt/lists/*
# Outside a versions folder, so yuyu update leaves it alone: a newer image replaces this one.
COPY --from=package /opt/yuyu-code /opt/yuyu-code
RUN ln -s /opt/yuyu-code/bin/yuyu /usr/local/bin/yuyu \
  && mkdir /workspace \
  && chown node:node /workspace

# Fixed so the container can publish it; the daemon picks a random one otherwise.
ENV KETTU_DIRECT_PORT=4567
# Tells the daemon it runs from this image, so apps offer the newer image instead of a self-update.
ENV KETTU_DOCKER_IMAGE=1
# Ensures os.homedir() succeeds even when the container runs as an arbitrary UID with no passwd entry.
ENV HOME=/home/node
USER node
WORKDIR /workspace
# The host's identity, settings, sessions and the agents' sign-ins; losing it unpairs every device.
VOLUME /home/node
EXPOSE 4567
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD yuyu status > /dev/null
ENTRYPOINT ["tini", "--", "yuyu"]
CMD ["run"]
