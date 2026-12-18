#!/bin/sh
# Pulls the language images the docker sandbox runs user code in. Run it on the Docker host.
# Keep IMAGES in step with LANGUAGES in server/modules/run/languages.js (docker.test.js checks that).
set -eu

IMAGES="python:3.12-slim node:22-slim rust:1-slim gcc:14 golang:1.24 eclipse-temurin:21 ruby:3.3-slim php:8.3-cli bash:5 mcr.microsoft.com/dotnet/sdk:10.0 danysk/kotlin:2.3.0-jdk22 swift:6.0 dart:3.9 nickblah/lua:5.4.9-alpine3.23 perl:5-slim r-base:4.5.2 haskell:9.12-slim-bookworm elixir:1.19-slim erlang:28-slim julia:1.11 kassany/alpine-ziglang:0.16.0 babashka/babashka:1.13.232 groovy:4-jdk21 ocaml/opam:debian-12-ocaml-5.2 nimlang/nim:2.2.6 crystallang/crystal:1.13 mcr.microsoft.com/powershell:lts-7.4-debian-12 racket/racket:8.14-full swipl:10.0.0"

if ! docker info >/dev/null 2>&1; then
  echo "pull-images: cannot reach the docker daemon. Is docker running, and can this user use it?" >&2
  exit 1
fi

failed=""
for image in $IMAGES; do
  echo "pulling $image"
  docker pull "$image" >/dev/null || failed="$failed $image"
done

if [ -n "$failed" ]; then
  echo "pull-images: could not pull:$failed" >&2
  exit 1
fi
echo "all language images are present"
