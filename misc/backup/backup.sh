#!/usr/bin/env bash
# Sauvegarde de MicroCRM : volumes Docker (certificats TLS de Caddy, instantanés
# Elasticsearch) et état du déploiement (commit, version des images).
# Les secrets (.env) ne sont PAS inclus : ils se sauvegardent à part, dans un
# gestionnaire de mots de passe (voir docs/plan-sauvegarde.md).
#
# Usage : misc/backup/backup.sh [dossier de destination]   (défaut : ./backups)
# Variables : BACKUP_KEEP (sauvegardes conservées, défaut 7)
set -euo pipefail

PROJECT=microcrm
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DEST_ROOT=${1:-"${ROOT}/backups"}
KEEP=${BACKUP_KEEP:-7}
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
DEST="${DEST_ROOT}/${STAMP}"
HELPER_IMAGE=alpine:3.23.8

# Volumes sauvegardés (s'ils existent) : données de Caddy, instantanés ES
VOLUMES=(caddy_data caddy_config es_snapshots)

mkdir -p "${DEST}"
DEST=$(cd "${DEST}" && pwd)
# Chemin vu par Docker : sous Git Bash (Windows), chemin Windows sans conversion
DOCKER_DEST="${DEST}"
if command -v cygpath >/dev/null 2>&1; then DOCKER_DEST=$(cygpath -m "${DEST}"); fi
docker() { MSYS_NO_PATHCONV=1 command docker "$@"; }

echo "Sauvegarde ${STAMP} vers ${DEST}"

# 1. Instantané Elasticsearch immédiat (si la stack ELK tourne), en plus de
#    l'instantané quotidien automatique de 1 h 30
if docker ps --format '{{.Names}}' | grep -qx "${PROJECT}-elasticsearch-1"; then
  echo "- instantané Elasticsearch"
  docker exec "${PROJECT}-elasticsearch-1" sh -c \
    'curl -fsS -u "elastic:${ELASTIC_PASSWORD}" -X PUT \
       "http://localhost:9200/_snapshot/microcrm-backup/manual-$(date -u +%Y%m%dt%H%M%Sz)?wait_for_completion=true" \
       -H "Content-Type: application/json" \
       -d "{\"indices\":\"microcrm-logs-*\",\"include_global_state\":true}" >/dev/null'
fi

# 2. Archive de chaque volume, lu en lecture seule par un conteneur jetable
for volume in "${VOLUMES[@]}"; do
  name="${PROJECT}_${volume}"
  if docker volume inspect "${name}" >/dev/null 2>&1; then
    echo "- volume ${name}"
    docker run --rm -v "${name}:/source:ro" -v "${DOCKER_DEST}:/backup" "${HELPER_IMAGE}" \
      tar czf "/backup/${volume}.tar.gz" -C /source .
  else
    echo "- volume ${name} absent, ignoré"
  fi
done

# 3. État du déploiement : de quoi reconstruire exactement la même version
{
  echo "date=${STAMP}"
  echo "commit=$(git -C "${ROOT}" rev-parse HEAD 2>/dev/null || echo inconnu)"
  echo "images=$(docker ps --filter "name=${PROJECT}-" --format '{{.Names}}={{.Image}}' | tr '\n' ' ')"
} > "${DEST}/manifest.txt"

# 4. Empreintes pour vérifier l'intégrité avant toute restauration
(cd "${DEST}" && sha256sum ./*.tar.gz manifest.txt > SHA256SUMS)

# 5. Rotation : seules les KEEP sauvegardes les plus récentes sont conservées
mapfile -t old < <(find "${DEST_ROOT}" -mindepth 1 -maxdepth 1 -type d -name '20*Z' | sort | head -n -"${KEEP}")
for dir in "${old[@]}"; do
  echo "- suppression de l'ancienne sauvegarde $(basename "${dir}")"
  rm -rf -- "${dir}"
done

du -sh "${DEST}"
echo "Sauvegarde terminée. À copier hors de ce serveur (voir docs/plan-sauvegarde.md)."
