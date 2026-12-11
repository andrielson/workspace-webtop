#!/usr/bin/with-contenv bash
# s6 longrun svc-ssh: the SSH server, in the foreground under s6 supervision.
#
# The policy is /etc/ssh/sshd_config, and the host keys come from
# /config/ssh_host_keys (init-ssh-host-keys, a dependency of this service).
#
# /run/sshd is the privilege-separation directory sshd needs at start. The
# Webtop image ships it; mkdir is idempotent, so the service still starts if
# the directory is ever missing.
#
# sshd has no long options: -D keeps it in the foreground, -e sends its log
# to stderr.

set -euo pipefail

mkdir --parents /run/sshd
exec /usr/sbin/sshd -D -e
