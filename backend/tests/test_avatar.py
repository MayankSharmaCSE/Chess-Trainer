"""Profile picture: set / replace / remove, validated, per user."""

import base64

from fastapi.testclient import TestClient

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64


def _signup(client: TestClient, name: str) -> dict:
    r = client.post("/api/auth/signup",
                    json={"username": name, "email": f"{name}@example.com", "password": "password123"})
    assert r.status_code == 201, r.text
    assert r.json()["user"]["avatar_url"] is None
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _url(mime: str, raw: bytes) -> str:
    return f"data:{mime};base64,{base64.b64encode(raw).decode()}"


def test_set_replace_remove_avatar(client):
    a = _signup(client, "avatar_a")
    b = _signup(client, "avatar_b")
    r = client.post("/api/auth/me/avatar", json={"image": _url("image/png", PNG)}, headers=a)
    assert r.status_code == 200, r.text
    assert r.json()["avatar_url"] == _url("image/png", PNG)
    assert client.get("/api/auth/me", headers=a).json()["avatar_url"] == _url("image/png", PNG)
    assert client.get("/api/auth/me", headers=b).json()["avatar_url"] is None  # per user

    r = client.post("/api/auth/me/avatar", json={"image": _url("image/jpeg", JPEG)}, headers=a)
    assert r.json()["avatar_url"].startswith("data:image/jpeg;base64,")

    assert client.delete("/api/auth/me/avatar", headers=a).json()["avatar_url"] is None
    assert client.get("/api/auth/me", headers=a).json()["avatar_url"] is None


def test_avatar_validation(client):
    a = _signup(client, "avatar_bad")
    bad = [
        _url("image/gif", b"GIF89a" + b"\x00" * 40),          # unsupported type
        _url("image/png", JPEG),                               # bytes don't match the type
        "data:image/png;base64,@@@not-base64@@@" + "A" * 40,   # corrupted
        "https://example.com/picture-of-me.png" + "x" * 10,    # not a data URL
        _url("image/png", b"\x89PNG\r\n\x1a\n" + b"\x00" * (256 * 1024)),  # too large
    ]
    for image in bad:
        assert client.post("/api/auth/me/avatar", json={"image": image}, headers=a).status_code == 422, image[:40]
    assert client.post("/api/auth/me/avatar", json={"image": _url("image/png", PNG)}).status_code == 401
