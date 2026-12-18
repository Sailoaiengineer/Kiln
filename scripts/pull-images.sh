#!/bin/sh
# Pulls the language images the docker sandbox runs user code in. Run it on the Docker host.
# Keep IMAGES in step with LANGUAGES in server/modules/run/languages.js (docker.test.js checks that).
set -eu

IMAGES="python:3.12-slim node:22-slim rust:1-slim gcc:14 golang:1.24 eclipse-temurin:21 ruby:3.3-slim php:8.3-cli bash:5"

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
