# syntax=docker/dockerfile:1
#
# Dockerfile multi-stage de MicroCRM.
# - Étapes de construction : outils (Node, JDK, Gradle), jamais publiées.
# - Images finales : uniquement le nécessaire à l'exécution, utilisateur non root.
# Choix justifiés dans docs/conteneurisation.md.

# Versions des images de base, figées (à mettre à jour volontairement)
ARG NODE_IMAGE=node:20.20.2-alpine3.23
ARG JDK_IMAGE=eclipse-temurin:17.0.21.1_2-jdk-alpine-3.23
ARG JRE_IMAGE=eclipse-temurin:17.0.21.1_2-jre-alpine-3.23
ARG CADDY_BUILDER_IMAGE=caddy:2.11.9-builder-alpine
ARG ALPINE_IMAGE=alpine:3.23.8

# Caddy et dépendances Go corrigées (CVE détectées par Trivy, corrigées dans le
# code de Caddy mais pas encore dans une version publiée). À retirer à la
# prochaine version de Caddy qui les inclut. Voir docs/conteneurisation.md.
ARG CADDY_VERSION=v2.11.9
ARG CADDY_REPLACES="github.com/klauspost/compress=github.com/klauspost/compress@v1.20.3 golang.org/x/net=golang.org/x/net@v0.65.0"

# -----------------------------------------------------------------------------
# front-build : installe les dépendances et compile Angular
# -----------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS front-build

WORKDIR /src

# Dépendances d'abord : la couche reste en cache tant que le lockfile ne change pas.
# --ignore-scripts : aucun script d'installation tiers n'est exécuté (aucun n'est
# nécessaire : esbuild obtient son binaire par une dépendance optionnelle).
COPY front/package.json front/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

# Script du package.json : Angular CLI installé par le lockfile, rien n'est
# téléchargé à la volée (contrairement à npx)
COPY front/ ./
RUN npm run build -- --configuration production

# -----------------------------------------------------------------------------
# back-build : exécute ./gradlew build, tests compris
# -----------------------------------------------------------------------------
FROM ${JDK_IMAGE} AS back-build

WORKDIR /src

# Wrapper et scripts de build d'abord : les dépendances restent en cache
COPY back/gradlew back/settings.gradle back/build.gradle ./
COPY back/gradle/ gradle/
RUN sed -i 's/\r$//' gradlew && chmod +x gradlew \
    && ./gradlew dependencies --no-daemon > /dev/null

COPY back/src/ src/
RUN ./gradlew build --no-daemon \
    && cp build/libs/microcrm-0.0.1-SNAPSHOT.jar /src/app.jar

# -----------------------------------------------------------------------------
# caddy-build : compile Caddy avec xcaddy (outil officiel) et des dépendances
# corrigées. Le binaire reste celui de la version officielle, modules identiques.
# -----------------------------------------------------------------------------
FROM ${CADDY_BUILDER_IMAGE} AS caddy-build

ARG CADDY_VERSION
ARG CADDY_REPLACES

RUN set -eu; \
    replaces=""; \
    for r in ${CADDY_REPLACES}; do replaces="${replaces} --replace ${r}"; done; \
    xcaddy build "${CADDY_VERSION}" ${replaces} --output /caddy; \
    /caddy version

# -----------------------------------------------------------------------------
# front : sert l'application avec Caddy (ports 80 et 443) et relaie /api vers back
# Base Alpine officielle + binaire Caddy : mêmes réglages que l'image caddy
# officielle, sans y empiler un second binaire (50 Mo de couche en double).
# -----------------------------------------------------------------------------
FROM ${ALPINE_IMAGE} AS front

COPY --from=caddy-build /caddy /usr/bin/caddy

# - correctifs de sécurité Alpine publiés depuis l'image de base ;
# - certificats racines (ACME, HTTPS) et types MIME (en-têtes Content-Type) ;
# - droit d'écouter sur 80 et 443 sans être root (setcap, outil retiré ensuite) ;
# - utilisateur dédié, propriétaire des seuls dossiers où Caddy écrit.
RUN apk upgrade --no-cache \
    && apk add --no-cache ca-certificates mailcap \
    && apk add --no-cache --virtual .setcap libcap-utils \
    && setcap cap_net_bind_service=+ep /usr/bin/caddy \
    && apk del --no-cache .setcap \
    && addgroup -S -g 10001 microcrm \
    && adduser -S -D -H -u 10001 -G microcrm microcrm \
    && mkdir -p /config/caddy /data/caddy /etc/caddy \
    && chown -R microcrm:microcrm /data /config

ENV XDG_CONFIG_HOME=/config \
    XDG_DATA_HOME=/data

COPY misc/docker/Caddyfile /etc/caddy/Caddyfile
COPY --from=front-build /src/dist/microcrm/browser /srv

WORKDIR /srv
USER microcrm

EXPOSE 80 443 443/udp

CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]

# -----------------------------------------------------------------------------
# back : exécute l'API Spring Boot (port 8080)
# -----------------------------------------------------------------------------
FROM ${JRE_IMAGE} AS back

# Correctifs de sécurité Alpine publiés depuis l'image de base, puis utilisateur dédié
RUN apk upgrade --no-cache \
    && addgroup -S -g 10001 microcrm \
    && adduser -S -D -H -u 10001 -G microcrm microcrm

WORKDIR /app
COPY --from=back-build /src/app.jar /app/app.jar

USER microcrm

# La JVM adapte sa mémoire à la limite du conteneur
ENV JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=75.0 -XX:+ExitOnOutOfMemoryError"

EXPOSE 8080

HEALTHCHECK --interval=10s --timeout=3s --start-period=60s --retries=5 \
    CMD wget -q -O /dev/null http://127.0.0.1:8080/actuator/health || exit 1

ENTRYPOINT ["java", "-jar", "/app/app.jar"]

# -----------------------------------------------------------------------------
# standalone : front et back dans un seul conteneur (démonstration locale,
# non publiée). Docker Compose reste la méthode recommandée.
# -----------------------------------------------------------------------------
FROM back AS standalone

USER root
RUN apk add --no-cache supervisor \
    && mkdir -p /data /config \
    && chown -R microcrm:microcrm /data /config

COPY --from=front /usr/bin/caddy /usr/bin/caddy
COPY --from=front /srv /srv
COPY misc/docker/Caddyfile /etc/caddy/Caddyfile
COPY misc/docker/supervisor.ini /etc/supervisor.ini

# Caddy relaie /api vers l'API du même conteneur
ENV API_UPSTREAM=127.0.0.1:8080 \
    XDG_DATA_HOME=/data \
    XDG_CONFIG_HOME=/config

USER microcrm

EXPOSE 80 443

HEALTHCHECK NONE
ENTRYPOINT []
CMD ["/usr/bin/supervisord", "-c", "/etc/supervisor.ini"]
