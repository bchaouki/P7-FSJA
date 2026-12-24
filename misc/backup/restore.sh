#!/usr/bin/env bash
# Restauration des volumes de MicroCRM depuis une sauvegarde de backup.sh.
# Les services qui utilisent les volumes doivent être ARRÊTÉS :
#   docker compose -f docker-compose.yml -f docker-compose.elk.yml down
#
# Usage : misc/backup/restore.sh <dossier de sauvegarde> [volume...]
#   sans liste de volumes : tous les volumes présents dans la sauvegarde
# Variables : VOLUME_PREFIX (défaut microcrm), pour restaurer dans d'autres
#   volumes, par exemple lors d'un test de restauration
set -euo pipefail

SOURCE=${1:?Usage : $0 <dossier de sauvegarde> [volume...]}
shift
PREFIX=${VOLUME_PREFIX:-microcrm}
HELPER_IMAGE=alpine:3.23.8

SOURCE=$(cd "${SOURCE}" && pwd)
DOCKER_SOURCE="${SOURCE}"
if command -v cygpath >/dev/null 2>&1; then DOCKER_SOURCE=$(cygpath -m "${SOURCE}"); fi
docker() { MSYS_NO_PATHCONV=1 command docker "$@"; }

# 1. Intégrité : aucune restauration d'une archive altérée
echo "Vérification des empreintes"
(cd "${SOURCE}" && sha256sum -c SHA256SUMS)

if [[ "$#" -gt 0 ]]; then
  volumes=("$@")
else
  mapfile -t volumes < <(cd "${SOURCE}" && ls ./*.tar.gz | xargs -n1 basename | sed 's/\.tar\.gz$//')
fi

# 2. Refus si un conteneur utilise encore un volume à restaurer
for volume in "${volumes[@]}"; do
  if [[ -n "$(docker ps -q --filter "volume=${PREFIX}_${volume}")" ]]; then
    echo "Le volume ${PREFIX}_${volume} est utilisé par un conteneur en cours : arrêter la stack d'abord." >&2
    exit 1
  fi
done

# 3. Restauration : contenu du volume remplacé par celui de l'archive
for volume in "${volumes[@]}"; do
  archive="${volume}.tar.gz"
  [[ -f "${SOURCE}/${archive}" ]] || { echo "Archive ${archive} absente" >&2; exit 1; }
  echo "- ${PREFIX}_${volume} <- ${archive}"
  docker volume create "${PREFIX}_${volume}" >/dev/null
  docker run --rm -v "${PREFIX}_${volume}:/target" -v "${DOCKER_SOURCE}:/backup:ro" "${HELPER_IMAGE}" \
    sh -c "find /target -mindepth 1 -delete && tar xzf /backup/${archive} -C /target"
done

echo "Restauration des volumes terminée."
echo "Version sauvegardée : $(grep '^commit=' "${SOURCE}/manifest.txt" || true)"
echo "Logs Elasticsearch : après redémarrage de la stack, restaurer un instantané (docs/plan-sauvegarde.md)."
