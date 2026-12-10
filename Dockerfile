FROM nginx:alpine

LABEL org.opencontainers.image.title="Komga Lite" \
      org.opencontainers.image.description="A fast, lightweight web interface for Komga" \
      org.opencontainers.image.licenses="MIT"

# Komga Lite settings (see README)
ENV KOMGA_URL=http://komga:25600 \
    KOMGA_API_KEY=""

RUN rm -f /etc/nginx/conf.d/default.conf

COPY nginx/templates/ /etc/nginx/templates/
COPY --chmod=755 nginx/15-komga-lite-env.envsh /docker-entrypoint.d/
COPY www/ /usr/share/nginx/html/

EXPOSE 80

HEALTHCHECK --interval=60s --timeout=3s --start-period=5s \
    CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
