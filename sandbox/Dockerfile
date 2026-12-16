# Code execution image for the CodeSandbox Durable Object.
# Internet is off inside the sandbox, so bake in any packages agents need.
FROM node:24-trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pip python3-venv coreutils \
 && rm -rf /var/lib/apt/lists/* \
 && pip3 install --no-cache-dir --break-system-packages requests pandas numpy \
 && mkdir /workspace
WORKDIR /workspace
CMD ["sleep", "infinity"]
