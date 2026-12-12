# workspace-webtop

This repository builds the workspace image: a browser-accessible Linux desktop derived
from the upstream webtop image, with a usable Docker for its default user and an SSH
server. The language below keeps the two Docker daemons and the two container lifecycles
apart, which is where most of the confusion in this project comes from.

## Language

**Webtop image**:
The upstream LinuxServer.io desktop image that the **Workspace image** is derived from.
_Avoid_: base image, upstream image

**Workspace image**:
The image this repository builds: the **Webtop image** plus a working **Embedded Docker**
and an **SSH server**.
_Avoid_: derived image, custom image, the image

**Workspace container**:
A running instance of the **Workspace image**.
_Avoid_: the container, webtop container

**abc**:
The default unprivileged user of the **Webtop image**, whose home is **/config**.
_Avoid_: default user, the user

**/config**:
The volume that holds every state meant to survive a **Recreation**.
_Avoid_: config dir, home

**Embedded Docker**:
The Docker daemon that runs inside the **Workspace container** and serves **abc**.
_Avoid_: DinD, inner docker, dind daemon

**Host Docker**:
The Docker daemon of the machine that runs the **Workspace container**, the one
**Embedded Docker** is distinct from.
_Avoid_: outer docker, host daemon

**Inner container**:
A container created through the **Embedded Docker**, running inside the **Workspace
container**.
_Avoid_: nested container, dind container

**Embedded Docker data**:
What the **Embedded Docker** keeps on **/config**: its images, its **Inner
containers** and their volumes.
_Avoid_: data-root, docker data

**Container environment**:
The environment every service of the **Workspace container** runs with: the variables the
container was started with, plus those the **Webtop image** derives from them at boot.
_Avoid_: environment variables, env, container env

**Restart**:
Starting the same **Workspace container** instance again, keeping everything that is in
it.
_Avoid_: reboot, re-run

**Recreation**:
Replacing a **Workspace container** with a new instance of the **Workspace image**,
keeping only **/config**.
_Avoid_: recreate, rebuild the container

**Desktop session**:
The session of **abc** that the **Webtop image** starts for the browser.
_Avoid_: browser session, web session, the desktop

**SSH server**:
The OpenSSH server the **Workspace image** adds, which accepts public-key logins for
**abc**.
_Avoid_: sshd, SSH, SSH access

**SSH session**:
A login of **abc** through the **SSH server**, interactive or not, which receives the
**Container environment** as a **Desktop session** does.
_Avoid_: ssh connection, ssh login
