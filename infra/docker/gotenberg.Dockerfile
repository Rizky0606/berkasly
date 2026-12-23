# syntax=docker/dockerfile:1

# Keep the conversion engine aligned with the pinned production image. The
# explicit packages make the font contract visible even when the upstream
# image changes its default font bundle.
FROM gotenberg/gotenberg:9.16.0

USER root

RUN apt-get update -qq \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
        fontconfig \
        fonts-crosextra-carlito \
        fonts-dejavu \
        fonts-liberation \
        fonts-liberation2 \
    && mkdir -p /usr/local/share/fonts/custom \
    && fc-cache -f \
    && rm -rf /var/lib/apt/lists/* /tmp/* /var/tmp/*

COPY infra/docker/fonts.conf /etc/fonts/local.conf

USER gotenberg
WORKDIR /home/gotenberg
