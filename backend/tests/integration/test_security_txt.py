"""Integration test for the .well-known/security.txt endpoint.

Waggle delegates security.txt to NCSC (Nationaal Cyber Security Centrum),
which runs the Coordinated Vulnerability Disclosure process for Dutch
government services. Duplicating Contact/Expires/Policy fields here would
just risk drift; redirecting keeps NCSC as single source of truth.
"""


async def test_security_txt_redirects_to_ncsc(client) -> None:
    r = await client.get("/.well-known/security.txt", follow_redirects=False)
    assert r.status_code == 301
    assert r.headers["location"] == "https://www.ncsc.nl/.well-known/security.txt"
