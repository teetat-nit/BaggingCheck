# AWS Emulator (open source, github.com/aws/aws-emulator) for local S3 tests (ADR-011).
# No prebuilt image is published: this builds one from the latest Linux package, as the
# emulator's own docs prescribe. Rebuild with --pull --no-cache to upgrade; never pin.
FROM public.ecr.aws/amazonlinux/amazonlinux:2023-minimal
ARG TARGETARCH
# Optional extra root CA(s), e.g. a corporate TLS-inspection proxy (Zscaler) on office
# networks. certs/ is filled by emulator.sh from EXTRA_CA_CERT_FILE; empty = no change.
# This adds trust for the proxy the host already trusts; TLS verification stays on.
COPY certs/ /etc/pki/ca-trust/source/anchors/
RUN update-ca-trust
RUN case "$TARGETARCH" in arm64) a=aarch64 ;; amd64) a=x86_64 ;; *) exit 1 ;; esac \
    && curl -fsSLo /tmp/aws-emulator.rpm \
       "https://downloads.aws.com/aws-emulator/packages/aws-emulator/LTS/latest/aws-emulator-$a.rpm" \
    && rpm -i /tmp/aws-emulator.rpm && rm /tmp/aws-emulator.rpm \
    && mkdir -p /home/emulator/.aws && chown -R 1000 /home/emulator && chmod 0700 /home/emulator/.aws
USER 1000
ENV HOME=/home/emulator
ENV PATH=/opt/aws-emulator/bin:$PATH
EXPOSE 9297
ENTRYPOINT ["aws-emulator", "-b", "0.0.0.0"]
