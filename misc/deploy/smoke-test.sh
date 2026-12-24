#!/usr/bin/env bash
# Vérification après déploiement (smoke test) : contrôles en lecture seule, aucune
# donnée créée. Code de sortie non nul au premier échec : déclencheur du retour
# arrière (docs/plan-deploiement.md).
#
# Usage : misc/deploy/smoke-test.sh [URL du site]   (défaut : https://localhost)
# Variables : CURL_OPTS (défaut -k, certificat de l'autorité locale de Caddy ;
#             mettre une valeur vide en production, certificat public)
set -uo pipefail

SITE=${1:-https://localhost}
CURL_OPTS=${CURL_OPTS--k}
failures=0

check() { # libellé, valeur obtenue, valeur attendue
  if [[ "$2" = "$3" ]]; then
    echo "OK    $1"
  else
    echo "ÉCHEC $1 : obtenu « $2 », attendu « $3 »"
    failures=$((failures + 1))
  fi
}
status() { curl ${CURL_OPTS} -s -o /dev/null -w '%{http_code}' --max-time 10 "$@"; }

# 1. Conteneurs : le back doit être sain (healthcheck Actuator)
back=$(docker inspect -f '{{.State.Health.Status}}' microcrm-back-1 2>/dev/null || echo absent)
check "back en bonne santé" "${back}" healthy
front=$(docker inspect -f '{{.State.Status}}' microcrm-front-1 2>/dev/null || echo absent)
check "front démarré" "${front}" running

# 2. Application servie en HTTPS, routage Angular
check "page d'accueil" "$(status "${SITE}/")" 200
check "route Angular (/persons/1)" "$(status "${SITE}/persons/1")" 200

# 3. API à travers Caddy
check "API personnes" "$(status "${SITE}/api/persons")" 200
check "API organisations" "$(status "${SITE}/api/organizations")" 200
check "API ressource absente" "$(status "${SITE}/api/persons/0")" 404

# 4. Sécurité : redirection HTTPS et en-têtes
http_site=${SITE/https:/http:}
check "HTTP redirigé vers HTTPS" "$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "${http_site}/")" 308
headers=$(curl ${CURL_OPTS} -s -D - -o /dev/null --max-time 10 "${SITE}/" | tr -d '\r')
check "en-tête X-Content-Type-Options" "$(grep -ci '^x-content-type-options: nosniff' <<<"${headers}")" 1
check "en-tête X-Frame-Options" "$(grep -ci '^x-frame-options: deny' <<<"${headers}")" 1
check "en-tête Server masqué" "$(grep -ci '^server:' <<<"${headers}")" 0

# 5. Exposition : l'API n'est pas joignable en direct depuis l'hôte
check "port 8080 du back non publié" "$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 http://localhost:8080/ || true)" 000

if [[ "${failures}" -gt 0 ]]; then
  echo "${failures} contrôle(s) en échec : déploiement NON validé, revenir à la version précédente."
  exit 1
fi
echo "Déploiement validé."
