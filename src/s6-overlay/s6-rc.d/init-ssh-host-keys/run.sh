#!/usr/bin/with-contenv bash
# s6 oneshot init-ssh-host-keys: makes sure the SSH host keys exist before
# svc-ssh starts.
#
# The keys live under /config so the server keeps its identity after a
# Restart and after a Recreation. They are created at first start, never
# baked into the image, and only root can read them: sshd loads them before
# dropping privileges.
#
# ssh-keygen has no long options.

set -euo pipefail

key_dir='/config/ssh_host_keys'
key_types=(ed25519 ecdsa rsa)

install --directory --owner=root --group=root --mode=0700 "${key_dir}"

for key_type in "${key_types[@]}"; do
  key="${key_dir}/ssh_host_${key_type}_key"

  # A key counts as present only when ssh-keygen can read it back: a first
  # start interrupted while a key was being written leaves a truncated file
  # behind, and sshd refuses to start on a host key it cannot load.
  if ! ssh-keygen -q -y -P '' -f "${key}" > /dev/null 2>&1; then
    rm --force "${key}" "${key}.pub"
    ssh-keygen -q -t "${key_type}" -N '' -f "${key}"
    echo "[init-ssh-host-keys] generated the ${key_type} host key"
  elif [[ ! -s "${key}.pub" ]]; then
    ssh-keygen -q -y -P '' -f "${key}" > "${key}.pub"
  fi

  chown root:root "${key}" "${key}.pub"
  chmod 0600 "${key}"
  chmod 0644 "${key}.pub"
done
