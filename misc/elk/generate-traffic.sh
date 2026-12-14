#!/usr/bin/env bash
# Génère du trafic varié sur MicroCRM pour alimenter le tableau de bord Kibana :
# navigation, lectures et créations via l'API, erreurs client (404, 400) et
# erreurs serveur (500). Les données créées sont en mémoire (HSQLDB) et
# disparaissent au redémarrage du back.
#
# Usage : misc/elk/generate-traffic.sh [nombre de tours] [URL du site]
set -euo pipefail

ROUNDS=${1:-20}
SITE=${2:-https://localhost}
API="${SITE}/api"

# -k : certificat de l'autorité locale de Caddy en développement
req() { curl -sk -o /dev/null -w '%{http_code} ' "$@"; }

for ((i = 1; i <= ROUNDS; i++)); do
  # Navigation : pages Angular et liste des personnes
  req "${SITE}/"
  req "${SITE}/persons/1"
  req "${API}/persons"
  req "${API}/organizations"
  req "${API}/persons/$((RANDOM % 3 + 1))"

  # Création d'une personne (201)
  req -X POST -H 'Content-Type: application/json' \
    -d "{\"firstName\":\"Test${i}\",\"lastName\":\"Trafic\",\"email\":\"test${i}@example.com\"}" \
    "${API}/persons"

  # Erreurs client : ressource absente (404), JSON invalide (400)
  if ((i % 2 == 0)); then req "${API}/persons/999${i}"; fi
  if ((i % 4 == 0)); then
    req -X POST -H 'Content-Type: application/json' -d '{json invalide' "${API}/persons"
  fi

  # Erreur serveur : suppression d'une organisation liée à des personnes (500,
  # anomalie connue du back, sans perte de données)
  if ((i % 5 == 0)); then req -X DELETE "${API}/organizations/1"; fi

  echo " <- tour ${i}/${ROUNDS}"
  sleep "0.$((RANDOM % 9 + 1))"
done
