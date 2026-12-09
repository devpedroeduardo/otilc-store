-- Roda uma vez, na criação do volume do Postgres das lojas (spec-043). Usuário de loja nenhum
-- conecta no banco administrativo; cada loja só conecta no próprio banco (scripts/vps/nova-loja.sh).
REVOKE CONNECT, TEMPORARY ON DATABASE postgres FROM PUBLIC;
