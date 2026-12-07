"""Repo-tracked shared promo assets and project-config path resolution."""
from pathlib import Path

KIT_DIR = Path(__file__).resolve().parents[1]
ASSETS_DIR = KIT_DIR / "assets"
OUTRO_FAMILY_PNG = ASSETS_DIR / "outro-family-16x9.png"
BGM_TRACK = ASSETS_DIR / "blueprints-of-ambition.m4a"

_KIT_PREFIX = "@kit/"


def resolve_shared(spec: str) -> Path | None:
    """Return the kit path for a ``@kit/...`` spec, or ``None`` for ordinary paths."""
    if not spec.startswith(_KIT_PREFIX):
        return None
    target = (KIT_DIR / spec[len(_KIT_PREFIX):]).resolve()
    if target != KIT_DIR and KIT_DIR not in target.parents:
        raise ValueError(f"@kit path escapes the promo kit: {spec}")
    return target


def resolve(spec: str, base: str | Path) -> str:
    """Resolve ``@kit/...`` against the kit, other paths against the project directory."""
    shared = resolve_shared(spec)
    if shared is not None:
        return str(shared)
    path = Path(spec)
    return str(path if path.is_absolute() else Path(base) / path)