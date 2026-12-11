"""The client stage's Sentry inputs stay in the client stage, and no source map leaves it.

Railway passes a service variable to a Docker build only through an ARG of its name, and an ARG
belongs to its stage, so these tests read the Dockerfile and pin where each one sits: after the
dependency install, before the build, never in a RUN line that could print the token, and never
in the final stage, whose only copy from the client stage is client/dist.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DOCKERFILE = ROOT / "Dockerfile"
SENTRY_ARGS = ["VITE_SENTRY_DSN", "SENTRY_AUTH_TOKEN", "SENTRY_PROJECT", "RAILWAY_GIT_COMMIT_SHA"]
# /assets serves anything in dist with a year's cache, so a build that leaves a map fails here.
BUILD_RUN = (
    "RUN npm run build && if find dist -name '*.map' | grep -q .; "
    "then echo 'client/dist holds a source map' >&2; exit 1; fi"
)


def _stages():
    """Each stage's lines, comments and blank lines left out, split at its FROM line."""
    stages = []
    for line in DOCKERFILE.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("FROM "):
            stages.append([])
        stages[-1].append(line)
    return stages


def test_the_client_stage_takes_the_sentry_inputs_between_its_install_and_its_build():
    client, _server = _stages()
    assert client[0].endswith(" AS client-builder")
    copy = client.index("COPY client/ ./")
    build = client.index(BUILD_RUN)
    assert client.index("RUN npm ci") < copy
    assert client[copy + 1:build] == [f"ARG {name}" for name in SENTRY_ARGS]


def test_no_run_line_names_the_token():
    for stage in _stages():
        assert not [line for line in stage if line.startswith("RUN ") and "SENTRY_AUTH_TOKEN" in line]


def test_the_final_stage_takes_only_the_built_files_from_the_client_stage():
    _client, server = _stages()
    assert not [line for line in server if "SENTRY" in line or "RAILWAY_GIT" in line]
    assert [line for line in server if "--from=client-builder" in line] == [
        "COPY --from=client-builder /client/dist ../client/dist"
    ]


def test_the_sentry_plugin_env_file_is_never_committed_or_sent_to_a_build():
    # The plugin reads .env.sentry-build-plugin from its working directory when it is built.
    assert ".env.*" in (ROOT / ".gitignore").read_text().splitlines()
    assert "**/.env.*" in (ROOT / ".dockerignore").read_text().splitlines()
