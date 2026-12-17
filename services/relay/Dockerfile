# syntax=docker/dockerfile:1
FROM --platform=$BUILDPLATFORM golang:1.27 AS build
ARG TARGETOS TARGETARCH VERSION=dev
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags "-s -w -X main.version=$VERSION" -o /out/yuyu-relay ./cmd/yuyu-relay
RUN mkdir -m 0700 /out/data

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /out/yuyu-relay /usr/local/bin/yuyu-relay
COPY --from=build --chown=65532:65532 /out/data /data
COPY LICENSE THIRD_PARTY_NOTICES.txt /usr/share/doc/yuyu-relay/
USER 65532:65532
ENV KETTU_RELAY_DATA=/data
VOLUME /data
EXPOSE 443 80
ENTRYPOINT ["/usr/local/bin/yuyu-relay"]
