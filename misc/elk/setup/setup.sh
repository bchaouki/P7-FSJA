#!/bin/bash
# Initialisation de la stack ELK, idempotente (relançable sans effet de bord).
#   setup.sh elasticsearch : mots de passe, rôle et utilisateur Logstash,
#                            politique de rétention, modèle d'index
#   setup.sh kibana        : import du tableau de bord
set -euo pipefail

ES_URL=http://elasticsearch:9200
KIBANA_URL=http://kibana:5601
DIR=$(dirname "$0")

# Appel authentifié (superutilisateur elastic), échoue sur toute réponse HTTP >= 400
call() {
  curl -fsS -u "elastic:${ELASTIC_PASSWORD}" "$@"
  echo
}

setup_elasticsearch() {
  echo "Mot de passe de kibana_system (compte de service de Kibana)"
  call -X POST "${ES_URL}/_security/user/kibana_system/_password" \
    -H 'Content-Type: application/json' \
    -d "{\"password\":\"${KIBANA_SYSTEM_PASSWORD}\"}"

  echo "Rétention : suppression des index de plus de 7 jours"
  call -X PUT "${ES_URL}/_ilm/policy/microcrm-logs" \
    -H 'Content-Type: application/json' -d @"${DIR}/ilm-policy.json"

  echo "Modèle d'index microcrm-logs-* (types des champs, rétention)"
  call -X PUT "${ES_URL}/_index_template/microcrm-logs" \
    -H 'Content-Type: application/json' -d @"${DIR}/index-template.json"

  echo "Rôle microcrm_logs_writer : écriture dans microcrm-logs-* uniquement"
  call -X PUT "${ES_URL}/_security/role/microcrm_logs_writer" \
    -H 'Content-Type: application/json' -d @"${DIR}/logstash-writer-role.json"

  echo "Utilisateur logstash_writer"
  call -X PUT "${ES_URL}/_security/user/logstash_writer" \
    -H 'Content-Type: application/json' \
    -d "{\"password\":\"${LOGSTASH_WRITER_PASSWORD}\",\"roles\":[\"microcrm_logs_writer\"],\"full_name\":\"Logstash MicroCRM\"}"

  echo "Dépôt d'instantanés microcrm-backup (volume es_snapshots)"
  # Volume monté ici et dans Elasticsearch : propriété donnée à l'UID 1000
  if [ -d /snapshots ] && [ "$(id -u)" = "0" ]; then chown -R 1000:0 /snapshots; fi
  call -X PUT "${ES_URL}/_snapshot/microcrm-backup" \
    -H 'Content-Type: application/json' \
    -d '{"type":"fs","settings":{"location":"/usr/share/elasticsearch/snapshots","compress":true}}'

  echo "Instantané quotidien (SLM) : logs et objets Kibana, 7 jours conservés"
  call -X PUT "${ES_URL}/_slm/policy/microcrm-daily" \
    -H 'Content-Type: application/json' -d @"${DIR}/slm-policy.json"
}

setup_kibana() {
  echo "Import du tableau de bord MicroCRM"
  call -X POST "${KIBANA_URL}/api/saved_objects/_import?overwrite=true" \
    -H 'kbn-xsrf: true' -F file=@/kibana/microcrm-dashboard.ndjson
}

case "${1:-}" in
  elasticsearch) setup_elasticsearch ;;
  kibana) setup_kibana ;;
  *) echo "Usage : $0 elasticsearch|kibana" >&2; exit 2 ;;
esac
echo "Initialisation ${1} terminée"
