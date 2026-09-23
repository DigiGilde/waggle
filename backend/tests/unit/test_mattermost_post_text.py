from waggle.integrations.mattermost import post_text


def _box(inner: str, color: str | None = None) -> str:
    attr = f' data-mm-color="{color}"' if color else ""
    return f'<div class="mm-attachment"{attr}>\n\n{inner}\n\n</div>'


def test_plain_message_is_unchanged() -> None:
    assert post_text({"message": "hallo"}) == "hallo"


def test_bot_attachment_becomes_markdown_in_a_coloured_box() -> None:
    post = {
        "message": "",
        "props": {
            "attachments": [
                {
                    "fallback": "Verslag: iets",
                    "color": "#123456",
                    "pretext": "**VERSLAG** · 11 juni",
                    "title": ":memo: Verslag van een rondetafelgesprek",
                    "title_link": "https://tkconv.example/doc",
                    "text": "Tag-extractie mislukt\n\n[Openen](https://tkconv.example/doc)",
                    "fields": [{"short": False, "title": "Gevonden op", "value": "wallet"}],
                    "footer": "via tkconv",
                }
            ]
        },
    }
    assert post_text(post) == "**VERSLAG** · 11 juni\n\n" + _box(
        "**[:memo: Verslag van een rondetafelgesprek](<https://tkconv.example/doc>)**\n\n"
        "Tag-extractie mislukt\n\n"
        "[Openen](https://tkconv.example/doc)\n\n"
        "**Gevonden op**\nwallet\n\n"
        "via tkconv",
        "#123456",
    )


def test_message_and_attachment_are_both_kept() -> None:
    post = {"message": "kijk", "props": {"attachments": [{"author_name": "CI", "text": "groen"}]}}
    assert post_text(post) == "kijk\n\n" + _box("CI\n\ngroen")


def test_fallback_when_attachment_has_nothing_else() -> None:
    post = {"props": {"attachments": [{"fallback": "alleen dit", "color": "#abc"}]}}
    assert post_text(post) == _box("alleen dit", "#abc")


def test_pretext_alone_gets_no_box() -> None:
    assert post_text({"props": {"attachments": [{"pretext": "kop"}]}}) == "kop"


def test_a_colour_that_is_not_a_hex_code_is_dropped() -> None:
    for color in ("good", "#12345", "#1234567", 'red" onclick="x', "#abc;x:y"):
        post = {"props": {"attachments": [{"text": "t", "color": color}]}}
        assert post_text(post) == _box("t"), color


def test_title_without_link_and_numeric_field_value() -> None:
    post = {
        "props": {
            "attachments": [
                {"title": "Build", "fields": [{"title": "Duur", "value": 42}, {"value": None}]}
            ]
        }
    }
    assert post_text(post) == _box("**Build**\n\n**Duur**\n42")


def test_malformed_props_are_ignored() -> None:
    assert post_text({"message": "x", "props": "nope"}) == "x"
    assert post_text({"message": "x", "props": {"attachments": "nope"}}) == "x"
    assert post_text({"message": "x", "props": {"attachments": ["nope", {}]}}) == "x"
    assert post_text({"props": {"attachments": [{"fields": "nope"}]}}) == ""
    assert post_text({"props": {"attachments": [{"fields": ["nope"]}]}}) == ""
