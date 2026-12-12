# Conventional-commit versioning via semantic-release

Versions are never bumped by hand, and no file in the repository carries one. [semantic-release](https://github.com/semantic-release/semantic-release) derives each version of the Workspace image from the conventional-commit history on a push to `main` (`feat` → minor, `fix` → patch, a breaking change → major) and publishes the image to GHCR, the git tag and the GitHub Release, in that order. The `latest` tag alone would leave the stacks that run the image without a stable reference to pin; tags made by hand would make "which version is running" depend on someone remembering to tag.

## Considered Options

- **The `latest` tag only**: no release machinery, but nothing would say which build of the Webtop image and which fixes a given reference contains, and a stack would be left pinning digests.
- **Git tags by hand**: stable references, but a forgotten tag silently ships changed image content under an old name.

## Consequences

- **The release tooling stays out of the dependency tree.** semantic-release and `@semantic-release/exec` run in the Release job from exact `npx --package` pins, on a Node the same job sets up: semantic-release 26 requires Node 26.13 or later, and the runner image ships Node 24. `package.json` carries no `version`. That job is the one place in this repository where something runs on Node rather than Bun.
- **The image push runs in `prepare`, so the tag is the publication record.** semantic-release core's order is prepare → tag push → publish. Had the push lived in a publish command, a failed build would strand a tag whose version every later run skips forever. A run cancelled between the image push and the tag push leaves an orphan image for a version that is never tagged, which is why the workflow never cancels a run on `main`.
- **No release commits to `main`.** `@semantic-release/git` and `@semantic-release/npm` are deliberately absent: a release commit pushed straight to `main` would collide with the pull-request-only flow.
- **Squash merges, and commitlint-checked pull request titles.** The title becomes the commit, and a non-conventional title silently releases nothing.
- **The Release job reads the gates' results instead of depending on them plainly.** Hygiene is skipped on a documentation-only diff and Test suite on every push to `main`, where the pull request already ran it; a skipped dependency would skip the release too. The job publishes when Changed paths succeeded and neither gate failed.
- **A new build of the Webtop image must be typed `fix`.** Renovate's default `chore(deps)` prefix would merge a changed image and release nothing, so `renovate.json` types the digest updates of the Webtop image's reference as `fix`: each one is a patch release, merged by itself once CI is green.
- **Release notes live in GitHub Releases.** There is no CHANGELOG file.
- **The series is anchored by the seed tag `v0.1.0`**, created by hand before the Release job first runs; without it the first release would be 1.0.0.
