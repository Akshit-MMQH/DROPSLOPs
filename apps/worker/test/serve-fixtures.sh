# Runs in a container: turns each fixture into a git repository and serves them over git://.
set -eu
export HOME=/tmp GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com
for source in /fixtures/*/; do
  name=$(basename "$source")
  mkdir -p "/tmp/repos/$name"
  cp -r "$source." "/tmp/repos/$name"
  cd "/tmp/repos/$name"
  rm -rf node_modules
  git init --quiet
  git add --all
  git commit --quiet --message fixture
  git rev-parse HEAD > "/tmp/repos/$name.sha"
done
touch /tmp/ready
exec git daemon --base-path=/tmp/repos --export-all --reuseaddr
