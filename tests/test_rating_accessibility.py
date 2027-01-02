"""Offline keyboard and accessibility regressions using only synthetic screen data."""

import os
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect, sync_playwright

STATIC = Path(__file__).parents[1] / "blindpanel" / "static"
ITEM = {
    "global_index": 0, "item_number": 1, "block_number": 1, "block_total_items": 2,
    "counter_label": "Item 1 of 2", "progress_aria_label": "First item",
    "letters": list("ABC"), "method": "bws_3", "k": 3, "require_full_play": True,
    "prompt": "Compare the motion", "prompt_id": "1", "rater_cue": "Movement",
    "clips": [{"letter": x, "url": f"/clip/{x}"} for x in "ABC"],
    "ask_q2": True, "question2": {"prompt": "Complete?", "options": [{"id": "yes", "label": "Yes"}]},
}


@pytest.fixture
def page():
    def respond(route):
        path = urlsplit(route.request.url).path
        if path in ("/", "/styles.css", "/app.js"):
            route.fulfill(path=STATIC / (path[1:] or "index.html"))
        elif path == "/api/state":
            route.fulfill(json=dict(ITEM, interstitial="session_start"))
        elif path == "/api/session/start":
            route.fulfill(json=ITEM)
        elif path == "/api/flag_flawed":
            route.fulfill(json={"flawed": True})
        elif path == "/api/submit":
            route.fulfill(json=dict(ITEM, interstitial="rest_break", item_number=2))
        elif path == "/api/session/resume_break":
            route.fulfill(json=dict(ITEM, interstitial="session_complete"))
        else:
            route.abort()

    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=os.getenv("BLINDPANEL_TEST_CHROMIUM"),
            args=["--disable-gpu", "--disable-background-networking"],
        )
        tab = browser.new_page(viewport={"width": 1440, "height": 900})
        tab.route("**/*", respond)
        tab.add_init_script("""
            Object.defineProperties(HTMLMediaElement.prototype, {
                currentTime: {writable: true, value: 0},
                duration: {value: 61 / 24},
                readyState: {value: 4},
                play: {value: async () => {}},
                pause: {value: () => {}}
            });
        """)
        tab.goto("http://blindpanel.test/")
        expect(tab.locator("#start-heading")).to_be_focused()
        tab.locator("#btn-begin-session").press("Enter")
        expect(tab.locator("h1.prompt-text")).to_be_focused()
        yield tab
        browser.close()


def test_layout_focus_and_flip_visibility(page):
    clips = page.get_by_role("group", name="Clip A", exact=True)
    expect(clips).to_have_count(1)
    expect(page.locator('.video-tile[aria-hidden="true"]')).to_have_count(2)
    page.keyboard.press("2")
    expect(clips).to_have_count(0)
    expect(page.get_by_role("group", name="Clip B", exact=True)).to_have_count(1)
    flip = page.locator('[data-flip-letter="B"]')
    expect(flip).to_have_attribute("aria-pressed", "true")
    page.locator("#notes-input").fill("keep draft")
    page.evaluate("window.original = document.querySelector('video')")
    flip.focus()
    page.set_viewport_size({"width": 3000, "height": 1100})
    grid = page.locator('[data-layout-mode="3up"]')
    expect(grid).to_be_focused()
    expect(flip).to_be_hidden()
    expect(page.locator('.video-tile[aria-hidden="false"]')).to_have_count(3)
    for mode in ("flip", "3up", "flip"):
        control = page.locator(f'[data-layout-mode="{mode}"]')
        control.press("Enter")
        expect(control).to_be_focused()
        expect(control).to_have_attribute("aria-pressed", "true")
    expect(flip).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#notes-input")).to_have_value("keep draft")
    assert page.evaluate("window.original === document.querySelector('video')")


def test_segmented_focus_and_pressed_states(page):
    page.keyboard.press("Tab")
    buttons = page.locator("button.seg-btn")
    expect(buttons).to_have_count(15)
    for button in buttons.all():
        button.focus()
        assert button.evaluate("""b => {
            const style = getComputedStyle(b);
            return b.matches(':focus-visible') && style.outlineStyle === 'solid'
                && parseFloat(style.outlineWidth) >= 2
                && parseFloat(style.outlineOffset) <= -parseFloat(style.outlineWidth);
        }""")
    for selector in ('[data-speed="0.5"]', '[data-loop-mode="bounce"]', '[data-zoom="2x"]',
                     '[data-flip-letter="C"]', '#btn-flag-flawed'):
        control = page.locator(selector)
        control.press("Space")
        expect(control).to_have_attribute("aria-pressed", "true")
    expect(page.locator('[data-speed="1.0"]')).to_have_attribute("aria-pressed", "false")
    theme = page.locator('[data-action="toggle-theme"]')
    previous = theme.get_attribute("aria-pressed")
    theme.press("Enter")
    expect(theme).not_to_have_attribute("aria-pressed", previous)


def test_timeline_unlock_ranking_and_transitions(page):
    slider = page.get_by_role("slider")
    status = page.locator("#vote-status")
    expect(status).to_have_attribute("role", "status")
    expect(status).to_contain_text("locked until")
    for key, frame in [("Home", 1), ("ArrowUp", 2), ("ArrowRight", 3), ("ArrowDown", 2),
                       ("ArrowLeft", 1), ("PageUp", 11), ("PageDown", 1), ("End", 61)]:
        slider.press(key)
        expect(slider).to_have_attribute("aria-valuenow", str(frame))
        expect(slider).to_have_attribute("aria-valuetext", f"Frame {frame} of 61")
        expect(slider).to_be_focused()
    expect(status).to_contain_text("Voting unlocked")
    for letter in "ABC":
        choice = page.locator(f'[data-q2-letter="{letter}"]')
        choice.press("Space")
        expect(choice).to_have_attribute("aria-pressed", "true")
    for role, letter in [("best", "A"), ("worst", "C")]:
        page.locator(f'[data-pick-role="{role}"][data-pick-letter="{letter}"]').press("Space")
    expect(status).to_contain_text("Order: A ≻ B ≻ C")
    page.locator("#btn-submit-item").press("Enter")
    expect(page.locator("#break-heading")).to_be_focused()
    page.locator("#btn-resume-break").press("Enter")
    expect(page.locator("#rater-complete-heading")).to_be_focused()


def test_load_error_uses_alert_and_theme_colors(page):
    page.route("**/api/state?*", lambda route: route.fulfill(status=503, body="Unavailable"))
    page.reload()
    alert = page.get_by_role("alert")
    expect(alert).to_contain_text("Unavailable")
    expect(alert).to_have_css("color", "rgb(127, 29, 29)")
    expect(alert).to_have_css("background-color", "rgb(254, 226, 226)")


def test_shortcuts_dialog_meets_wcag_target_size_and_spacing_at_320px(page):
    page.set_viewport_size({"width": 320, "height": 640})
    page.locator("#btn-shortcuts").click()
    dialog = page.locator("dialog.shortcuts-dialog[open]")
    expect(dialog).to_be_visible()

    checkbox = dialog.locator("input[type='checkbox']")
    close_btn = dialog.get_by_role("button", name="Close", exact=True)
    cb_box = checkbox.bounding_box()
    btn_box = close_btn.bounding_box()
    assert cb_box is not None and btn_box is not None
    assert cb_box["width"] >= 24 and cb_box["height"] >= 24
    assert btn_box["width"] >= 24 and btn_box["height"] >= 24

    # Verify controls do not overlap and maintain >= 8px separation
    label_box = dialog.locator(".shortcuts-toggle-label").bounding_box()
    assert label_box is not None
    vertical_gap = btn_box["y"] - (label_box["y"] + label_box["height"])
    horizontal_gap = btn_box["x"] - (label_box["x"] + label_box["width"])
    assert vertical_gap >= 8 or horizontal_gap >= 8, (label_box, btn_box)

    close_btn.click()
    expect(page.locator("#btn-shortcuts")).to_be_focused()


def test_bounce_loop_mode_reverses_playback_at_end_instead_of_jumping_to_zero(page):
    bounce_btn = page.locator('[data-loop-mode="bounce"]')
    bounce_btn.click()
    expect(bounce_btn).to_have_attribute("aria-pressed", "true")

    # Simulate lead video reaching the end and firing 'ended' while playing in Bounce mode
    page.evaluate("""() => {
        const v = document.querySelector('video[data-clip-letter="A"]');
        v.currentTime = v.duration - 0.01;
        v.dispatchEvent(new Event('ended'));
    }""")
    page.wait_for_timeout(260)
    t_after = page.evaluate("() => document.querySelector('video[data-clip-letter=\"A\"]').currentTime")
    dur = page.evaluate("() => document.querySelector('video[data-clip-letter=\"A\"]').duration")
    assert 0.05 < t_after < dur - 0.05, f"Expected reverse bounce position between 0.05 and {dur - 0.05}, got {t_after}"

    # Switching back to Loop mode resets forward looping
    loop_btn = page.locator('[data-loop-mode="loop"]')
    loop_btn.click()
    expect(loop_btn).to_have_attribute("aria-pressed", "true")
