# Keep the data of the Embedded Docker under /config

The Embedded Docker runs as root inside the Workspace container, whose root filesystem is an overlayfs mount, and the kernel refuses to use a directory on that mount as the upper directory of another overlay: with the daemon's default `data-root` (`/var/lib/docker`), `docker ps` and `docker pull` work while every `docker run` fails with `failed to mount … fstype: overlay … invalid argument`. The Workspace image therefore ships `/etc/docker/daemon.json` with `data-root` set to `/config/.local/share/docker`: the volume at /config is a real filesystem, the native `overlayfs` driver works on it, an Inner container starts in about 5 s, and its image and state live on the volume, so they survive a Restart and a Recreation.

## Considered Options

- `fuse-overlayfs`, with the data left on the root filesystem of the Workspace container: works (about 4 s), at the price of an extra binary, a second storage configuration and the classic image store.
- The `native` storage driver: works on any filesystem, but copies whole layers (about 35 s for the same Inner container).
- A second volume mounted at `/var/lib/docker`: keeps the daemon's default path, but adds a volume to mount, back up and migrate next to /config, which is defined as the volume holding every state meant to survive a Recreation.
- `/config/.docker/data`: on the volume at /config, but the daemon creates the missing parent `/config/.docker` as `root:root 711`, and abc can no longer write its Docker CLI configuration there: `docker build` and `docker buildx ls` fail with `mkdir /config/.docker/buildx: permission denied`.
- `/config/.local/share/docker` (chosen): on the same volume, and the location rootless Docker uses by default.

## Consequences

The daemon creates its data directory itself, as `root:root 710`; abc reaches it only through the Docker socket. When `/config/.local` or `/config/.local/share` does not exist yet, the daemon creates those parents too, as `root:root 711`, and abc can no longer write under `~/.local/share`. On a fresh volume the desktop session usually creates them first; whether it does is a race with the start of the daemon, tracked in [Keep ~/.local/share writable for abc when the Embedded Docker creates it first](https://github.com/andrielson/workspace-webtop/issues/11).
