#!/usr/bin/env bash
set -euo pipefail

if (( ${#VERSION} > 128 )); then
  echo "Version '$VERSION' exceeds Docker's 128-character tag limit." >&2
  exit 1
fi

image="ghcr.io/$(printf '%s' "$GITHUB_REPOSITORY" | tr '[:upper:]' '[:lower:]')"
release_flags=(--latest=false)
beta_label=
stable_version='[0-9]+\.[0-9]+\.[0-9]+'
if [[ "$GITHUB_REF" == refs/heads/main && "$VERSION" =~ ^$stable_version$ ]]; then
  # Rerunning an older release must not move latest back from a newer release.
  stable_tags=$(git tag --contains "$GITHUB_SHA" --list '[0-9]*' | sed -nE "/^$stable_version\$/p")
  if [[ -z "$stable_tags" || "$stable_tags" == "$VERSION" ]]; then
    release_flags=(--latest)
  fi
elif [[ ( "$GITHUB_REF" == refs/heads/feat/* || "$GITHUB_REF" == refs/heads/feature/* ) &&
        "$VERSION" =~ ^$stable_version-(beta-[a-zA-Z0-9-]+)\.[0-9]+$ ]]; then
  beta_label=${BASH_REMATCH[1]}
  release_flags+=(--prerelease)
else
  echo "Unexpected release version '$VERSION' for '$GITHUB_REF'." >&2
  exit 1
fi

# Reserve the version on the tested commit so an interrupted publish can be retried.
if tagged_commit=$(git rev-parse --verify "refs/tags/$VERSION^{commit}" 2>/dev/null); then
  if [[ "$tagged_commit" != "$GITHUB_SHA" ]]; then
    echo "$VERSION already points to $tagged_commit." >&2
    exit 1
  fi
  if result=$(gh api --silent "repos/$GITHUB_REPOSITORY/releases/tags/$VERSION" 2>&1); then
    echo "$VERSION already has a published release."
    exit 0
  elif [[ "$result" != *'(HTTP 404)'* ]]; then
    echo "$result" >&2
    exit 1
  fi
else
  gh api --silent --method POST "repos/$GITHUB_REPOSITORY/git/refs" \
    -f "ref=refs/tags/$VERSION" -f "sha=$GITHUB_SHA"
fi

docker load -i "$RUNNER_TEMP/immich-notify.tar"
printf '%s' "$GH_TOKEN" | docker login ghcr.io --username "$GITHUB_ACTOR" --password-stdin
docker tag "$TEST_IMAGE" "$image:$VERSION"
docker push "$image:$VERSION"
if [[ "${release_flags[0]}" == --latest ]]; then
  docker tag "$TEST_IMAGE" "$image:latest"
  docker push "$image:latest"
fi

# Use the previous beta from this branch, or the previous stable release.
previous=
if [[ -n "$beta_label" ]]; then
  previous=$(git describe --first-parent --tags --abbrev=0 \
    --match "[0-9]*-$beta_label.[0-9]*" "$GITHUB_SHA^" 2>/dev/null) || previous=
fi
if [[ -z "$previous" ]]; then
  previous=$(git describe --first-parent --tags --abbrev=0 \
    --match '[0-9]*.[0-9]*.[0-9]*' --exclude '*-*' "$GITHUB_SHA^" 2>/dev/null) || previous=
fi
range="$GITHUB_SHA"
if [[ -n "$previous" ]]; then
  range="$previous..$range"
fi

{
  printf '[Container package](%s/%s/pkgs/container/%s)\n\n' \
    "$GITHUB_SERVER_URL" "$GITHUB_REPOSITORY" "${GITHUB_REPOSITORY#*/}"
  printf '    docker pull %s:%s\n\n' "$image" "$VERSION"
  printf '## Changelog\n\n'
  git log --first-parent --format="- %s ([%h]($GITHUB_SERVER_URL/$GITHUB_REPOSITORY/commit/%H))" "$range"
  if [[ -n "$previous" ]]; then
    printf '\n[Compare %s to %s](%s/%s/compare/%s...%s)\n' \
      "$previous" "$VERSION" "$GITHUB_SERVER_URL" "$GITHUB_REPOSITORY" "$previous" "$VERSION"
  fi
} | gh release create "$VERSION" --verify-tag --title "$VERSION" --notes-file - "${release_flags[@]}"
