# Keycloak 26.8.2, pinned by digest, pre-built for production `start --optimized`.
# Build-time options are fixed here so the container never re-augments at boot,
# which is what lets it run with a read-only root filesystem.
FROM quay.io/keycloak/keycloak:26.8.2@sha256:7e66a96e4739239070aeaf72e4c5decf0f7f682cfc725b9f7ea2b336eaba38b3 AS builder
ENV KC_DB=postgres \
    KC_HEALTH_ENABLED=true \
    KC_METRICS_ENABLED=false \
    KC_CACHE=local \
    KC_FEATURES_DISABLED=impersonation,device-flow,ciba,kerberos
RUN /opt/keycloak/bin/kc.sh build

FROM quay.io/keycloak/keycloak:26.8.2@sha256:7e66a96e4739239070aeaf72e4c5decf0f7f682cfc725b9f7ea2b336eaba38b3
COPY --from=builder /opt/keycloak/ /opt/keycloak/
# Seyf sign-in theme (login pages only); the realm selects it with loginTheme=seyf.
COPY --chown=1000:0 themes/seyf /opt/keycloak/themes/seyf
USER 1000
# Health lives on the management port (9000), which is never routed by Caddy.
HEALTHCHECK --interval=10s --timeout=5s --start-period=90s --retries=12 \
  CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/9000 && printf 'GET /health/ready HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n' >&3 && grep -q '\"UP\"' <&3"]
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized", "--import-realm"]
