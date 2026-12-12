# The Workspace image: the Webtop image plus a working Embedded Docker and an
# SSH server. Vocabulary: GLOSSARY.md at the repository root.
#
# The base is the rolling ubuntu-xfce tag pinned by digest. Renovate follows
# the digest and opens a pull request for every upstream build, so a base bump
# is never done by hand.

FROM linuxserver/webtop:ubuntu-xfce@sha256:0525c88f16b68821d3f74d0550424856b97492633eb46b03bbebe116e4147282

# The Webtop image ships openssh-client only, and its apt lists are empty.
# Installing openssh-server generates a set of host keys: they are removed
# here, because the SSH server creates its own at first start
# (init-ssh-host-keys), so no private key is baked into the image.

RUN apt-get update \
  && apt-get install --yes --no-install-recommends openssh-server \
  && rm --recursive --force /var/lib/apt/lists/* \
  && rm --force /etc/ssh/ssh_host_*_key /etc/ssh/ssh_host_*_key.pub

# The Embedded Docker keeps its data in a directory of its own under /config,
# the volume that survives a Recreation. Upstream's svc-docker service reads
# this file when it starts the daemon
# (docs/adr/0002-embedded-docker-data-directory-under-config.md).

COPY docker/daemon.json /etc/docker/daemon.json

# The SSH server policy: public-key logins for abc, on port 22.

COPY ssh/sshd_config /etc/ssh/sshd_config

# Two s6 services, merged into the service tree of the Webtop image:
#   init-ssh-host-keys (oneshot) creates the host keys at first start, under
#                      /config/ssh_host_keys, readable by root only
#   svc-ssh (longrun)   runs sshd in the foreground
# Each service keeps its logic in run.sh, a file ShellCheck and Prettier
# cover; svc-ssh/run only hands over to it, because s6 requires that name.

COPY s6-overlay/ /etc/s6-overlay/

# Modes are set here rather than taken from the build context, so the image
# does not depend on the umask of the checkout: u=rwX,go=rX gives directories
# 0755 and every other file 0644, like the rest of the service tree.

RUN chmod --recursive u=rwX,go=rX \
  /etc/s6-overlay/s6-rc.d/init-ssh-host-keys \
  /etc/s6-overlay/s6-rc.d/svc-ssh \
  /etc/s6-overlay/s6-rc.d/user/contents.d/init-ssh-host-keys \
  /etc/s6-overlay/s6-rc.d/user/contents.d/svc-ssh \
  && chmod 0755 \
    /etc/s6-overlay/s6-rc.d/init-ssh-host-keys/run.sh \
    /etc/s6-overlay/s6-rc.d/svc-ssh/run \
    /etc/s6-overlay/s6-rc.d/svc-ssh/run.sh

# Port 22 joins the 3000 (HTTP) and 3001 (HTTPS) ports the Webtop image exposes.

EXPOSE 22
