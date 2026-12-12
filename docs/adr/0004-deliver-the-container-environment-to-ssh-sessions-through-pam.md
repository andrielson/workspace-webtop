# Deliver the Container environment to SSH sessions through PAM

OpenSSH builds a fresh environment for every session: the variables of the login (`USER`, `LOGNAME`, `HOME`, `PATH`, `MAIL`, `SHELL`, the `SSH_*` family) and, as the only one taken from the daemon's own environment, `TZ`. The SSH server ran under `with-contenv` and held the Container environment, but no SSH session received it, while a Desktop session does: a coding agent started over SSH could not read a token the Workspace container was given — `GH_TOKEN` for `gh`, for instance. The Workspace image therefore turns PAM on in the SSH server (`UsePAM yes`) with a PAM stack of its own, and its SSH service builds at every start, under `/run` and readable by root only, a `KEY=VALUE` file from the record s6 keeps of the Container environment (`/run/s6/container_environment`). `pam_env.so` hands that file to every session the SSH server starts — an interactive shell or not, in any shell, the `bash -c` of a coding agent included — so an SSH session receives the Container environment as a Desktop session does, and keeps the variables of the login itself (`TERM`, `HOME`, `SHELL`, `PWD`, `MAIL`, `USER`, `LOGNAME`, the `SSH_*` family) at the values they have today.

The Webtop image gives `abc` a `~/.bashrc` and no `~/.profile`, so a login shell of bash — an interactive `ssh` session, a `bash -l` — never read it and started without `~/.local/bin`. The image ships the rule in `/etc/profile.d` instead: a login shell of bash that finds no profile file of the user's own reads `~/.bashrc`.

## Considered Options

- **`SetEnv` in `sshd_config`**: OpenSSH 10.2 hands the session the literal text (`TITLE=${TITLE}`); a reference to the daemon's environment is never expanded, so the policy would carry a line per variable, with its value written out.
- **`PermitUserEnvironment` and a generated `~/.ssh/environment`**: the file lives in the home of `abc`, on /config, so every token would rest on the volume in plain text, and the option lets a public key carry `environment=` entries.
- **Shell startup files alone**: a login shell reads `/etc/profile.d`, an `ssh <host> <command>` session is not a login shell, and the only startup file bash reads there is the user's own `~/.bashrc`, a file on /config the image does not own. Remote clients and coding agents start their processes that way.
- **Ubuntu's stock `/etc/pam.d/sshd`, with a `pam_env.so` line**: works, with and without privileges, but it also prints the motd and the last login, and loads `/etc/environment` and `/etc/default/locale`, which override `PATH` and `LANG`.
- **Creating `~/.profile` on /config at first start**: what a Debian system does for a new user, but the image would write into the home of `abc`.
- **A second mechanism for the values `pam_env` cannot carry**, startup files of bash reading the s6 record: it would cover them for bash only, at the price of a second loader to keep in step with the first.

## Consequences

- **The SSH server owns `/etc/pam.d/sshd`, and the stack is minimal.** It delivers the environment and nothing else: a session changes in nothing but its environment — nothing is printed at login, and the same logins are accepted and refused as before.
- **A variable is handed over verbatim or not at all.** `pam_env` reads a line at a time and cuts a value at the first `#`; it strips the quotes of a value that starts with one; and the second line of a multi-line value would be read as a variable of its own. A variable whose value holds a line break or `#`, or starts with a quote, is left out of SSH sessions — never handed over altered — and the SSH service names each one it left out in its log at start. A Desktop session keeps such a variable, an SSH session does not, and the README says so.
- **With PAM on, sshd no longer sets `MAIL`**: the service keeps it at the value it had.
- **Nothing is kept under /config.** The file is rebuilt from the record at every start of the Workspace container, so a Restart hands over the environment the container was started with, and a Recreation the new one.
- **The rule in `/etc/profile.d` covers bash only**, and a profile file of the user's own (`~/.bash_profile`, `~/.bash_login`, `~/.profile`) takes precedence over it.
- **Out of scope, and unchanged**: `sudo`, which drops the environment by its own policy; Inner containers, which receive only what `docker run` passes; `docker exec`, which already carries the variables the container was started with; and a process started inside the Workspace container by neither an SSH session nor a Desktop session.
