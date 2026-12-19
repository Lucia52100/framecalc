#!/usr/bin/env python3
"""Repeatable browser acceptance checks for the Framecalc instrument UI.

Usage (from the repository root):
    python tests/browser_acceptance.py
    python tests/browser_acceptance.py --out-dir .work/framecalc-rework

The script starts its own local server on 127.0.0.1:8810 unless --base-url is
given, uses the installed Chrome (or FRAMECALC_CHROME), and never changes the
checked-in screenshots. Review screenshots go to --out-dir.
"""

from __future__ import annotations

import argparse
import functools
import http.server
import os
import re
import socketserver
import struct
import sys
import threading
import time
import traceback
import urllib.request
from pathlib import Path

from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = ROOT / ".work" / "framecalc-rework"
EXPECTED_CACHE = "framecalc-v1.1.0-r1"
OLD_PHRASES = [
    "别等拍完才问",
    "在按下快门前",
    "把画面算清楚",
    "暖象牙纸",
    "陶土",
    "先量取景",
    "先说清三件事",
    "算术，不替代试拍",
    "并不是一张必然好看的照片",
    "把拍摄前的算术，留在拍摄前",
]
WARM_WORDS = [
    "--paper",
    "--oat",
    "--sand",
    "--clay",
    "--ink",
    "Noto Serif SC",
    "noto-serif-sc",
    "#faf9f5",
    "#f5f4ed",
    "#e8e6dc",
    "#d97757",
    "#b86145",
    "#ffb85a",
    "#9edacb",
]
INSTRUMENT_TOKENS = [
    "--graphite",
    "--graphite-raised",
    "--graphite-recess",
    "--text-primary",
    "--text-secondary",
    "--text-dim",
    "--signal",
    "--signal-ink",
    "--signal-green",
    "--line",
    "--line-strong",
    "--font-sans",
    "--font-mono",
]
QUESTION_MARKS = re.compile(r"[?？]")


class CheckFailure(AssertionError):
    pass


def check(condition: object, message: str) -> None:
    if not condition:
        raise CheckFailure(message)


def normalized(text: str | None) -> str:
    return " ".join((text or "").split())


def read(relative: str) -> str:
    return (ROOT / relative).read_text(encoding="utf-8")


def attach_errors(page) -> list[str]:
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(f"pageerror: {error}"))
    page.on("console", lambda msg: errors.append(f"console.{msg.type}: {msg.text}") if msg.type == "error" else None)
    return errors


def no_console_errors(errors: list[str], where: str) -> None:
    check(not errors, f"{where} emitted browser errors: {errors[:4]}")


def text_of(page, selector: str) -> str:
    return normalized(page.locator(selector).text_content())


def wait_text(page, selector: str, needle: str, timeout: int = 4000) -> None:
    page.wait_for_function(
        "(arg) => { const el = document.querySelector(arg.selector); return el && el.textContent.replace(/\\s+/g, ' ').includes(arg.needle); }",
        arg={"selector": selector, "needle": needle},
        timeout=timeout,
    )


def wait_ready(page) -> None:
    page.wait_for_function(
        "() => { const h = document.querySelector('#frameHeadline'); return h && h.textContent.includes('5.14') && h.textContent.includes('3.43'); }",
        timeout=5000,
    )


def box(page, selector: str):
    return page.locator(selector).bounding_box()


def check_in_viewport(page, selector: str, where: str) -> None:
    locator = page.locator(selector)
    check(locator.count() == 1, f"{where}: expected one {selector}, found {locator.count()}")
    check(locator.is_visible(), f"{where}: {selector} is not visible without any interaction")
    bounds = locator.bounding_box()
    check(bounds is not None, f"{where}: {selector} has no layout box")
    w = page.viewport_size["width"]
    h = page.viewport_size["height"]
    check(bounds["width"] > 0 and bounds["height"] > 0, f"{where}: {selector} has zero size")
    check(
        bounds["x"] >= -0.5 and bounds["y"] >= -0.5 and bounds["x"] + bounds["width"] <= w + 0.5 and bounds["y"] + bounds["height"] <= h + 0.5,
        f"{where}: {selector} is outside the initial {w}x{h} viewport: {bounds}",
    )


def check_no_copy_rot(page, where: str) -> None:
    body = page.locator("body").inner_text()
    check(not QUESTION_MARKS.search(body), f"{where}: visible text still contains a question mark")
    for phrase in OLD_PHRASES:
        check(phrase not in body, f"{where}: retired copy is still visible: {phrase}")


def check_no_document_overflow(page, where: str) -> None:
    metrics = page.evaluate(
        "() => ({ inner: window.innerWidth, doc: document.documentElement.scrollWidth, body: document.body.scrollWidth })"
    )
    check(
        metrics["doc"] <= metrics["inner"] + 1 and metrics["body"] <= metrics["inner"] + 1,
        f"{where}: horizontal overflow {metrics}",
    )


def new_page(context):
    context.set_default_timeout(7000)
    context.set_default_navigation_timeout(30000)
    return context.new_page()


def ensure_ready(page, url: str) -> list[str]:
    errors = attach_errors(page)
    page.goto(url, wait_until="networkidle", timeout=30000)
    wait_ready(page)
    return errors


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):  # noqa: A002
        pass

    def handle_error(self, request, client_address):
        # Browsers routinely cancel in-flight font/image requests during teardown.
        if isinstance(sys.exc_info()[1], ConnectionError):
            return
        super().handle_error(request, client_address)


class LocalServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def start_server(port: int):
    handler = functools.partial(QuietHandler, directory=str(ROOT))
    server = LocalServer(("127.0.0.1", port), handler)
    thread = threading.Thread(target=server.serve_forever, name="framecalc-acceptance-http", daemon=True)
    thread.start()
    return server


def desktop_first_screen(browser, base: str, out: Path) -> None:
    context = browser.new_context(viewport={"width": 1440, "height": 900}, locale="zh-CN", color_scheme="dark")
    page = new_page(context)
    try:
        errors = ensure_ready(page, base + "/")
        for selector in ["#frameSensor", "#frameFocal", "#frameDistance", "#frameHeadline", "#frameCopy"]:
            check_in_viewport(page, selector, "desktop first screen")
        check_in_viewport(page, "#introTrigger", "desktop first screen")
        trigger = page.get_by_role("button", name=re.compile("工具介绍"))
        check(trigger.count() == 1 and trigger.is_visible(), "desktop: a discoverable 工具介绍 button is required")
        trigger_box = trigger.bounding_box()
        check(trigger_box and 34 <= trigger_box["height"] <= 48, f"desktop: 工具介绍 button should be compact and usable, got {trigger_box}")
        check_no_copy_rot(page, "desktop first screen")

        check(page.locator(".hero").count() == 0 and page.locator(".lens-plate").count() == 0, "desktop: old hero / lens-plate is still present")
        check(page.locator(".workbench").count() == 1, "desktop: the instrument workbench is missing")
        structural = page.evaluate(
            """() => {
              const css = getComputedStyle(document.querySelector('.workbench'));
              const rect = document.querySelector('.workbench').getBoundingClientRect();
              const tabs = [...document.querySelectorAll('[role=tab]')].map(t => t.getBoundingClientRect());
              return { display: css.display, columns: css.gridTemplateColumns.split(' ').length,
                       radius: parseFloat(css.borderTopLeftRadius), shadow: css.boxShadow,
                       width: rect.width, tabs: tabs.map(t => ({x:t.x,y:t.y,w:t.width,h:t.height})),
                       bg: getComputedStyle(document.body).backgroundColor,
                       copyParent: document.querySelector('#frameCopy').closest('.result-top') !== null };
            }"""
        )
        check(structural["display"] == "grid" and structural["columns"] >= 2, f"desktop: workbench must use a two-column instrument grid, got {structural}")
        check(structural["radius"] <= 6 and structural["shadow"] == "none", f"desktop: workbench should be angular with no card shadow, got {structural}")
        tabs = structural["tabs"]
        check(len(tabs) == 3, "desktop: three calculation tabs are required")
        check(max(t["x"] for t in tabs) - min(t["x"] for t in tabs) <= 2, f"desktop: mode tabs should form a vertical rail, got {tabs}")
        check(tabs[1]["y"] - tabs[0]["y"] > 50 and tabs[2]["y"] - tabs[1]["y"] > 50, f"desktop: rail tabs are not vertically spaced: {tabs}")
        check(structural["copyParent"], "desktop: the primary copy action belongs in the result header (.result-top)")
        check(structural["bg"] == "rgb(9, 13, 16)", f"desktop: expected graphite body background, got {structural['bg']}")
        check_no_document_overflow(page, "desktop 1440px")

        page.evaluate("document.fonts.ready")
        out.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(out / "framecalc-desktop.png"), full_page=False, caret="initial")
        no_console_errors(errors, "desktop first screen")
    finally:
        context.close()


def desktop_intro_dialog(browser, base: str, out: Path) -> None:
    context = browser.new_context(viewport={"width": 1440, "height": 900}, locale="zh-CN", color_scheme="dark")
    page = new_page(context)
    try:
        errors = ensure_ready(page, base + "/")
        trigger = page.locator("#introTrigger")
        dialog = page.locator("#toolIntro")
        check(trigger.count() == 1 and dialog.count() == 1, "intro: trigger and dialog elements are required")
        check(trigger.get_attribute("aria-haspopup") == "dialog", "intro: trigger should declare aria-haspopup=dialog")
        check(dialog.evaluate("(el) => !el.open"), "intro: dialog starts open")
        check(dialog.get_attribute("aria-modal") == "true", "intro: dialog needs aria-modal=true")
        check(dialog.get_attribute("aria-labelledby") in ("introTitle", "intro-title"), "intro: dialog needs aria-labelledby")
        check(bool(dialog.get_attribute("aria-describedby")), "intro: dialog needs aria-describedby")
        check(not dialog.is_visible(), "intro: dialog must be hidden before opening")

        trigger.click()
        dialog.wait_for(state="visible", timeout=7000)
        opened = dialog.evaluate(
            "(el) => ({open: el.open, modal: el.matches(':modal'), activeInside: el.contains(document.activeElement), activeId: document.activeElement && document.activeElement.id})"
        )
        check(opened["open"] and opened["modal"], f"intro: expected a modal dialog, got {opened}")
        check(opened["activeInside"], f"intro: focus did not move into the dialog: {opened}")

        copy = normalized(dialog.text_content())
        required = ["取景", "景深", "ND", "5.14 × 3.43 m", "2.74–3.32 m", "8.192 秒", "超焦距", "弥散圆", "1500", "薄透镜", "2^", "互易律", "试拍"]
        for fragment in required:
            check(fragment in copy, f"intro: dialog content is missing the reference fact {fragment!r}")
        check(not QUESTION_MARKS.search(copy), "intro: dialog copy should not use question marks")
        guide_link = dialog.get_by_role("link", name=re.compile("完整公式|公式与边界"))
        check(guide_link.count() == 1 and "docs/GUIDE.html" in (guide_link.first.get_attribute("href") or ""), "intro: link to the complete guide is required")
        close_button = dialog.get_by_role("button", name="关闭工具介绍")
        check(close_button.count() == 1 and close_button.is_visible(), "intro: labelled close button is required")

        for _ in range(12):
            page.keyboard.press("Tab")
            check(dialog.evaluate("(el) => el.contains(document.activeElement)"), "intro: Tab escapes the open dialog")
        for _ in range(8):
            page.keyboard.press("Shift+Tab")
            check(dialog.evaluate("(el) => el.contains(document.activeElement)"), "intro: Shift+Tab escapes the open dialog")

        check_no_document_overflow(page, "intro dialog desktop")
        out.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(out / "framecalc-desktop-intro.png"), full_page=False, caret="initial")

        page.keyboard.press("Escape")
        dialog.wait_for(state="hidden", timeout=7000)
        check(dialog.evaluate("(el) => !el.open"), "intro: Escape did not close the dialog")
        check(page.evaluate("document.activeElement && document.activeElement.id") == "introTrigger", "intro: focus was not restored to the trigger after Escape")

        page.keyboard.press("Enter")
        dialog.wait_for(state="visible", timeout=7000)
        check(dialog.evaluate("(el) => el.contains(document.activeElement)"), "intro: keyboard opening did not move focus into dialog")
        close_button = dialog.get_by_role("button", name="关闭工具介绍")
        close_button.click()
        dialog.wait_for(state="hidden", timeout=7000)
        check(page.evaluate("document.activeElement && document.activeElement.id") == "introTrigger", "intro: focus was not restored after the close button")

        trigger.click()
        dialog.wait_for(state="visible", timeout=7000)
        bounds = dialog.bounding_box()
        check(bounds is not None, "intro: dialog has no box")
        y = min(900 - 8, max(8, bounds["y"] + bounds["height"] / 2))
        x = bounds["x"] - 8 if bounds["x"] > 12 else bounds["x"] + bounds["width"] + 8
        check(0 <= x <= 1440, f"intro: no backdrop point available beside dialog {bounds}")
        page.mouse.click(x, y)
        dialog.wait_for(state="hidden", timeout=7000)
        check(page.evaluate("document.activeElement && document.activeElement.id") == "introTrigger", "intro: focus was not restored after clicking the backdrop")
        trigger.click()
        dialog.wait_for(state="visible", timeout=7000)
        Esc_return = page.locator("[data-intro-close]").last
        Esc_return.click()
        dialog.wait_for(state="hidden", timeout=7000)
        check(page.evaluate("document.activeElement && document.activeElement.id") == "introTrigger", "intro: bottom close action did not restore focus")
        no_console_errors(errors, "intro dialog")
    finally:
        context.close()


def calculator_regression(browser, base: str) -> None:
    context = browser.new_context(viewport={"width": 1440, "height": 900}, locale="zh-CN", color_scheme="dark")
    context.add_init_script(
        "window.__copied = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { window.__copied.push(text); } }, configurable: true });"
    )
    page = new_page(context)
    try:
        errors = ensure_ready(page, base + "/")
        # Frame defaults and live recomputation.
        for needle in ["5.14", "3.43"]:
            check(needle in text_of(page, "#frameHeadline"), "frame: default headline lost its coverage result")
        check(text_of(page, "#frameFovH") == "54.4°", f"frame: horizontal FOV changed: {text_of(page, '#frameFovH')}")
        check(text_of(page, "#frameFovV") == "37.8°", f"frame: vertical FOV changed: {text_of(page, '#frameFovV')}")
        check(text_of(page, "#frameFovD") == "63.4°", f"frame: diagonal FOV changed: {text_of(page, '#frameFovD')}")
        check(text_of(page, "#frameEquiv") == "35 mm", f"frame: equivalent focal changed: {text_of(page, '#frameEquiv')}")
        check(text_of(page, "#frameCrop") == "1 ×", f"frame: crop factor changed: {text_of(page, '#frameCrop')}")
        check(text_of(page, "#frameArea") == "17.63 m²", f"frame: area changed: {text_of(page, '#frameArea')}")
        page.locator("#frameFocal").fill("70")
        wait_text(page, "#frameHeadline", "2.57")
        wait_text(page, "#frameHeadline", "1.71")
        check(text_of(page, "#frameFovH") == "28.8°", f"frame: recomputed FOV is wrong: {text_of(page, '#frameFovH')}")
        check(text_of(page, "#frameEquiv") == "70 mm", "frame: recomputed equivalent focal is wrong")
        page.locator('[data-reset="frame"]').click()
        wait_text(page, "#frameHeadline", "5.14")
        check(page.locator("#frameFocal").input_value() == "35", "frame: reset did not restore 35 mm")

        # Invalid input and recovery.
        page.locator("#frameFocal").fill("0")
        page.locator("#frameInvalid").wait_for(state="visible", timeout=7000)
        check(page.locator("#frameFocal").get_attribute("aria-invalid") == "true", "frame: invalid focal input lacks aria-invalid")
        check(page.locator("#frameCopy").is_disabled(), "frame: copy should be disabled while input is invalid")
        page.locator("#frameFocal").fill("35")
        page.locator("#frameInvalid").wait_for(state="hidden", timeout=7000)
        wait_text(page, "#frameHeadline", "5.14")
        check(page.locator("#frameFocal").get_attribute("aria-invalid") is None, "frame: aria-invalid was not cleared")
        check(not page.locator("#frameCopy").is_disabled(), "frame: copy did not re-enable after fixing input")

        # DOF defaults, infinite far boundary, reset.
        page.locator("#tab-dof").click()
        page.locator("#panel-dof").wait_for(state="visible", timeout=7000)
        for needle in ["2.74", "3.32"]:
            wait_text(page, "#dofHeadline", needle)
        check(text_of(page, "#dofNear") == "2.74 m", f"dof: near boundary changed: {text_of(page, '#dofNear')}")
        check(text_of(page, "#dofFar") == "3.32 m", f"dof: far boundary changed: {text_of(page, '#dofFar')}")
        check(text_of(page, "#dofTotal") == "57.7 cm", f"dof: total depth changed: {text_of(page, '#dofTotal')}")
        check(text_of(page, "#dofHyper") == "31 m", f"dof: hyperfocal changed: {text_of(page, '#dofHyper')}")
        check(text_of(page, "#dofCoc") == "0.0288 mm", f"dof: CoC changed: {text_of(page, '#dofCoc')}")
        check(text_of(page, "#dofMag") == "1 : 59", f"dof: magnification changed: {text_of(page, '#dofMag')}")
        page.locator("#dofDistance").fill("100")
        wait_text(page, "#dofFar", "∞")
        check(text_of(page, "#dofNear") == "23.65 m", f"dof: near boundary at 100 m should be 23.65 m: {text_of(page, '#dofNear')}")
        check(text_of(page, "#dofTotal") == "∞", "dof: total depth should be infinite beyond hyperfocal")
        page.locator('[data-reset="dof"]').click()
        wait_text(page, "#dofFar", "3.32 m")
        check(page.locator("#dofDistance").input_value() == "3", "dof: reset did not restore 3 m")

        # ND defaults, preset/recompute, infinite-free range guard.
        page.locator("#tab-nd").click()
        page.locator("#panel-nd").wait_for(state="visible", timeout=7000)
        wait_text(page, "#ndExactOut", "8.192")
        check("8.19" in text_of(page, "#ndHeadline"), f"nd: default headline should show the stored shutter 8.19 秒, got {text_of(page, '#ndHeadline')}")
        nd_text = text_of(page, "#ndResult")
        for needle in ["8.192", "1024 ×", "0.0977%", "8 秒"]:
            check(needle in nd_text, f"nd: expected {needle!r} in result text: {nd_text}")
        check(page.locator("#ndStops").input_value() == "10", "nd: default stops changed")
        page.locator('[data-nd-preset="3"]').click()
        wait_text(page, "#ndExactOut", "0.064")
        check("1/15.6" in text_of(page, "#ndHeadline"), f"nd: preset shutter should display 1/15.6 秒, got {text_of(page, '#ndHeadline')}")
        check(page.locator("#ndStops").input_value() == "3", "nd: preset did not set stops to 3")
        check(page.locator('[data-nd-preset="3"]').get_attribute("aria-pressed") == "true", "nd: preset aria-pressed did not update")
        check(page.locator('[data-nd-preset="10"]').get_attribute("aria-pressed") == "false", "nd: old preset stayed pressed")
        page.locator("#ndStops").fill("25")
        page.locator("#ndInvalid").wait_for(state="visible", timeout=7000)
        check(page.locator("#ndStops").get_attribute("aria-invalid") == "true", "nd: invalid stops lacks aria-invalid")
        check(page.locator("#ndCopy").is_disabled(), "nd: copy should be disabled for invalid stops")
        page.locator('[data-reset="nd"]').click()
        wait_text(page, "#ndExactOut", "8.192")
        check(page.locator("#ndStops").input_value() == "10", "nd: reset did not restore 10 stops")

        # Keyboard tab roving still works.
        page.locator("#tab-nd").focus()
        page.keyboard.press("Home")
        check(page.evaluate("document.activeElement.id") == "tab-frame", "tabs: Home should focus the first tab")
        check(page.locator("#tab-frame").get_attribute("aria-selected") == "true", "tabs: Home should select the first tab")
        page.keyboard.press("ArrowRight")
        check(page.evaluate("document.activeElement.id") == "tab-dof", "tabs: ArrowRight should move focus to the next tab")
        page.locator("#tab-frame").click()
        page.locator("#panel-frame").wait_for(state="visible", timeout=7000)

        # Copy uses the clipboard API and reports via the live toast.
        page.locator("#frameCopy").click()
        page.locator("#toast").wait_for(state="visible", timeout=7000)
        wait_text(page, "#toast", "取景")
        wait_text(page, "#toast", "已复制")
        check("已复制" in text_of(page, "#toast"), f"copy: unexpected toast: {text_of(page, '#toast')}")
        copied = page.evaluate("window.__copied")
        check(len(copied) == 1, f"copy: clipboard write count is {len(copied)}")
        for needle in ["取景尺", "5.14", "3.43", "54.4°", "17.63"]:
            check(needle in copied[0], f"copy: clipboard text is missing {needle!r}")

        # Local persistence survives reload.
        page.locator("#frameFocal").fill("50")
        wait_text(page, "#frameHeadline", "3.6")
        check("50" in (page.evaluate("localStorage.getItem('framecalc:v1')") or ""), "persistence: state was not written")
        page.reload(wait_until="networkidle")
        page.wait_for_function("() => document.querySelector('#frameFocal').value === '50'", timeout=4000)
        wait_text(page, "#frameHeadline", "3.6")
        check(not errors, f"calculator after interactions: console/page errors: {errors}")
        no_console_errors(errors, "calculator regression")
    finally:
        context.close()


def mobile_first_screen(browser, base: str, out: Path) -> None:
    context = browser.new_context(
        viewport={"width": 390, "height": 844},
        device_scale_factor=1,
        is_mobile=True,
        has_touch=True,
        locale="zh-CN",
        color_scheme="dark",
    )
    page = new_page(context)
    try:
        errors = ensure_ready(page, base + "/")
        for selector in ["#frameSensor", "#frameFocal", "#frameDistance", "#frameHeadline", "#frameCopy"]:
            check_in_viewport(page, selector, "mobile first screen")
        check_in_viewport(page, "#introTrigger", "mobile first screen")
        trigger_box = box(page, "#introTrigger")
        check(trigger_box and 36 <= trigger_box["height"] <= 48, f"mobile: intro trigger should be a comfortable compact target: {trigger_box}")
        check_no_copy_rot(page, "mobile first screen")
        check_no_document_overflow(page, "mobile default screen")

        mobile_layout = page.evaluate(
            """() => {
              const tabs = [...document.querySelectorAll('[role=tab]')].map(t => { const r=t.getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,h:r.height}; });
              const panel = getComputedStyle(document.querySelector('#panel-frame'));
              const workbench = getComputedStyle(document.querySelector('.workbench'));
              const focal = getComputedStyle(document.querySelector('#frameFocal'));
              return { tabs, dir: panel.flexDirection, display: panel.display, workbenchCols: workbench.gridTemplateColumns.split(' ').length,
                       inputFont: parseFloat(focal.fontSize), scrollX: window.scrollX };
            }"""
        )
        tabs = mobile_layout["tabs"]
        check(max(t["y"] for t in tabs) - min(t["y"] for t in tabs) <= 2, f"mobile: mode tabs should become a horizontal strip, got {tabs}")
        check(all(t["w"] > 90 and t["h"] >= 44 for t in tabs), f"mobile: mode tabs are too cramped: {tabs}")
        check(max(t["w"] for t in tabs) - min(t["w"] for t in tabs) <= 2, f"mobile: mode tab widths should be even: {tabs}")
        check(mobile_layout["display"] == "flex" and mobile_layout["dir"] == "column", f"mobile: form and result should stack in column order: {mobile_layout}")
        check(mobile_layout["inputFont"] >= 16, f"mobile: input text must be at least 16px to avoid zoom: {mobile_layout}")

        # Each mode must be usable on the narrow layout without page overflow.
        for tab, panel in [("#tab-dof", "#panel-dof"), ("#tab-nd", "#panel-nd")]:
            page.locator(tab).click()
            page.locator(panel).wait_for(state="visible", timeout=7000)
            check_no_document_overflow(page, f"mobile {panel}")
        narrow_check = page.evaluate(
            """() => {
              const selectors = ['#ndBase', '#ndStops', '#ndCopy', '#ndHeadline'];
              return selectors.map(s => { const el=document.querySelector(s); const r=el.getBoundingClientRect(); return {s,x:r.x,right:r.right,width:r.width}; });
            }"""
        )
        for item in narrow_check:
            check(item["x"] >= -0.5 and item["right"] <= 390.5 and item["width"] > 0, f"mobile ND control escapes 390px viewport: {item}")
        page.locator("#tab-dof").click()
        page.locator("#panel-dof").wait_for(state="visible", timeout=7000)
        dof_fields = page.evaluate(
            """() => ['#dofSensor','#dofFocal','#dofAperture','#dofDistance','#dofCopy'].map(s => { const r=document.querySelector(s).getBoundingClientRect(); return {s,x:r.x,right:r.right,y:r.y,width:r.width,height:r.height}; })"""
        )
        for item in dof_fields:
            check(item["x"] >= -0.5 and item["right"] <= 390.5 and item["width"] > 0, f"mobile DOF control escapes 390px viewport: {item}")
        page.locator("#tab-frame").click()
        page.locator("#panel-frame").wait_for(state="visible", timeout=7000)
        wait_ready(page)
        check_no_document_overflow(page, "mobile returned frame screen")

        page.evaluate("document.fonts.ready")
        out.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(out / "framecalc-mobile.png"), full_page=False, caret="initial")
        no_console_errors(errors, "mobile first screen")
    finally:
        context.close()


def mobile_intro_dialog(browser, base: str) -> None:
    context = browser.new_context(
        viewport={"width": 390, "height": 844}, device_scale_factor=1, is_mobile=True, has_touch=True, locale="zh-CN", color_scheme="dark"
    )
    page = new_page(context)
    try:
        errors = ensure_ready(page, base + "/")
        page.locator("#introTrigger").click()
        dialog = page.locator("#toolIntro")
        dialog.wait_for(state="visible", timeout=7000)
        bounds = dialog.bounding_box()
        check(bounds is not None, "mobile intro: no dialog box")
        check(bounds["x"] >= 0 and bounds["y"] >= 0 and bounds["x"] + bounds["width"] <= 390.5 and bounds["y"] + bounds["height"] <= 844.5, f"mobile intro: dialog escapes viewport: {bounds}")
        check_no_document_overflow(page, "mobile intro dialog")
        close = dialog.get_by_role("button", name="关闭工具介绍")
        check(close.is_visible(), "mobile intro: close button is not visible")
        check(bounds["height"] < 830, f"mobile intro: dialog should fit without being a full-screen wall: {bounds}")
        for _ in range(10):
            page.keyboard.press("Tab")
            check(dialog.evaluate("(el) => el.contains(document.activeElement)"), "mobile intro: Tab escapes the dialog")
        page.keyboard.press("Escape")
        dialog.wait_for(state="hidden", timeout=7000)
        check(page.evaluate("document.activeElement && document.activeElement.id") == "introTrigger", "mobile intro: focus not restored")
        no_console_errors(errors, "mobile intro dialog")
    finally:
        context.close()


def guide_review(browser, base: str, out: Path) -> None:
    for label, viewport, mobile in [("desktop", {"width": 1440, "height": 900}, False), ("mobile", {"width": 390, "height": 844}, True)]:
        context = browser.new_context(viewport=viewport, device_scale_factor=1, is_mobile=mobile, has_touch=mobile, locale="zh-CN", color_scheme="dark")
        page = new_page(context)
        try:
            errors = attach_errors(page)
            page.goto(base + "/docs/GUIDE.html", wait_until="networkidle", timeout=30000)
            page.locator("h1").wait_for(state="visible", timeout=7000)
            check(page.locator("h1").count() == 1, "guide: expected exactly one h1")
            check(page.locator(".chapter").count() == 6, "guide: six chapters are required")
            check(page.locator("h2").count() >= 6, "guide: chapters need h2 headings")
            check(not QUESTION_MARKS.search(page.locator("body").inner_text()), f"guide {label}: visible text still asks questions")
            for phrase in OLD_PHRASES:
                check(phrase not in page.locator("body").inner_text(), f"guide {label}: retired copy remains: {phrase}")
            check_no_document_overflow(page, f"guide {label}")
            colors = page.evaluate(
                "() => ({bg:getComputedStyle(document.body).backgroundColor, token:getComputedStyle(document.documentElement).getPropertyValue('--graphite').trim()})"
            )
            check(colors["bg"] == "rgb(9, 13, 16)" and colors["token"] == "#090d10", f"guide {label}: new graphite tokens did not apply: {colors}")
            check(page.locator(".formula").count() >= 6, "guide: formulas should remain present")
            check(page.locator(".example").count() >= 3, "guide: worked examples should remain present")
            out.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(out / f"framecalc-guide-{label}.png"), full_page=False, caret="initial")
            no_console_errors(errors, f"guide {label}")
        finally:
            context.close()


def offline_pwa(browser, base: str) -> None:
    context = browser.new_context(viewport={"width": 1440, "height": 900}, locale="zh-CN", color_scheme="dark")
    page = new_page(context)
    try:
        errors = ensure_ready(page, base + "/")
        page.evaluate("navigator.serviceWorker.ready.then(() => true)")
        page.reload(wait_until="networkidle", timeout=30000)
        wait_ready(page)
        page.wait_for_function("() => navigator.serviceWorker.controller !== null", timeout=5000)
        cache_info = page.evaluate(
            """async () => {
              const keys = await caches.keys();
              const paths = {};
              for (const key of keys) {
                const cache = await caches.open(key);
                paths[key] = (await cache.keys()).map(r => new URL(r.url).pathname).sort();
              }
              return { keys, paths };
            }"""
        )
        check(cache_info["keys"] == [EXPECTED_CACHE], f"pwa: expected only the new cache {EXPECTED_CACHE}, got {cache_info['keys']}")
        cached = cache_info["paths"].get(EXPECTED_CACHE, [])
        for path in ["/", "/docs/GUIDE.html", "/docs/guide.css", "/styles.css", "/src/app.js", "/src/calc.js", "/manifest.webmanifest"]:
            check(path in cached, f"pwa: cache {EXPECTED_CACHE} is missing {path}: {cached}")
        check(not any("noto-serif-sc" in p for p in cached), f"pwa: old serif font is still precached: {cached}")

        context.set_offline(True)
        page.reload(wait_until="load", timeout=30000)
        wait_ready(page)
        check(page.locator("#frameSensor").is_visible(), "offline: frame controls are not usable")
        page.locator("#frameFocal").fill("70")
        wait_text(page, "#frameHeadline", "2.57")
        wait_text(page, "#frameHeadline", "1.71")
        page.locator("#tab-dof").click()
        page.locator("#panel-dof").wait_for(state="visible", timeout=7000)
        wait_text(page, "#dofHeadline", "2.74")
        page.goto(base + "/docs/GUIDE.html", wait_until="load", timeout=30000)
        page.locator("h1").wait_for(state="visible", timeout=7000)
        guide_bg = page.evaluate("getComputedStyle(document.body).backgroundColor")
        check(guide_bg == "rgb(9, 13, 16)", f"offline: guide stylesheet was not usable from cache, background={guide_bg}")
        check(page.locator(".formula").count() >= 6, "offline: guide content failed to load")
        context.set_offline(False)
        no_console_errors(errors, "offline service-worker flow")
    finally:
        try:
            context.set_offline(False)
        except Exception:
            pass
        context.close()


def png_size(path: Path) -> tuple[int, int]:
    data = path.read_bytes()[:24]
    check(data[:8] == b"\x89PNG\r\n\x1a\n", f"screenshots: {path.name} is not a PNG")
    return struct.unpack(">II", data[16:24])


def static_contract() -> None:
    index = read("index.html")
    css = read("styles.css")
    guide = read("docs/GUIDE.html")
    guide_css = read("docs/guide.css")
    app = read("src/app.js")
    sw = read("sw.js")
    manifest = read("manifest.webmanifest")
    readme = read("README.md")
    package = read("package.json")

    for label, source in [("index.html", index), ("docs/GUIDE.html", guide), ("src/app.js", app), ("README.md", readme), ("manifest.webmanifest", manifest)]:
        for phrase in OLD_PHRASES:
            check(phrase not in source, f"static: retired copy {phrase!r} remains in {label}")
    for label, source in [("docs/GUIDE.html", guide), ("README.md", readme), ("manifest.webmanifest", manifest)]:
        check(not QUESTION_MARKS.search(re.sub(r"https?://\\S+", "", source)), f"static: question-mark copy remains in {label}")
    check('lang="zh-CN"' in index, "static: index should declare zh-CN")
    check('name="theme-color" content="#090d10"' in index, "static: theme-color should be the graphite #090d10")
    check('name="color-scheme" content="dark"' in index, "static: color-scheme should declare dark")
    title = re.search(r"<title>(.*?)</title>", index, re.S)
    description = re.search(r'<meta name="description" content="([^"]+)"', index)
    check(title and description, "static: title and meta description are required")
    check("Framecalc" in title.group(1) and "取景" in title.group(1) and "景深" in title.group(1) and "ND" in title.group(1), f"static: title should state brand and value: {title.group(1)}")
    check(not QUESTION_MARKS.search(title.group(1) + description.group(1)), "static: metadata should not ask a question")
    for word in ["离线", "取景", "景深", "ND"]:
        check(word in description.group(1), f"static: meta description should mention {word}")
    check('id="calculator"' in index or 'id="framePanel"' in index, "static: calculator anchor is missing")
    for required in ['id="introTrigger"', 'id="toolIntro"', 'role="dialog"', 'aria-modal="true"', 'aria-labelledby=', 'aria-describedby=', 'data-intro-close', 'id="introClose"']:
        check(required in index, f"static: intro dialog hook {required!r} is missing")
    check('id="introTrigger"' in index and 'aria-haspopup="dialog"' in index, "static: intro trigger needs aria-haspopup=dialog")
    check("<script>" not in index and "<script" in index, "static: scripts must stay external for the strict CSP")
    check("onclick=" not in index and "onclick=" not in guide and "onclick=" not in app, "static: inline event handlers violate the CSP")
    check("noto-serif-sc" not in index and "noto-serif-sc" not in css and "noto-serif-sc" not in guide and "noto-serif-sc" not in guide_css, "static: old serif font still referenced")
    check(not (ROOT / "assets/fonts/noto-serif-sc.woff2").exists(), "static: unused Noto Serif SC font file should be removed")
    check((ROOT / "assets/fonts/noto-sans-sc.woff2").is_file(), "static: local Noto Sans SC font is required for offline typography")
    for label, source in [("styles.css", css), ("docs/guide.css", guide_css)]:
        lowered = source.lower()
        for word in WARM_WORDS:
            check(word.lower() not in lowered, f"static: {label} still contains old warm-paper token/palette {word!r}")
        for token in INSTRUMENT_TOKENS:
            check(token in source, f"static: {label} is missing new instrument token {token}")
        check("border-radius: 26px" not in source.replace(" ", " "), f"static: {label} still uses the old 26px card radius")
    check("grid-template-columns" in css and "flex-direction: column" in css and "@media" in css, "static: styles.css needs explicit desktop/mobile structure")
    check('role="dialog"' in index and ('aria-labelledby="introTitle"' in index or 'aria-labelledby="intro-title"' in index), "static: dialog needs an accessible name reference")
    check("framecalc-v1.1.0-r1" in sw and "framecalc-v1.0.0" not in sw, "static: service-worker cache version was not bumped")
    check("docs/guide.css" in sw, "static: guide stylesheet must be precached for offline use")
    parsed_manifest = __import__("json").loads(manifest)
    check(parsed_manifest.get("name") == "取景尺 Framecalc" and parsed_manifest.get("short_name") == "取景尺", "static: manifest product names changed unexpectedly")
    manifest_desc = parsed_manifest.get("description", "")
    check(manifest_desc and manifest_desc not in OLD_PHRASES and not QUESTION_MARKS.search(manifest_desc), "static: manifest description needs the new copy")
    for word in ["离线", "取景", "景深", "ND"]:
        check(word in manifest_desc, f"static: manifest description should mention {word}")
    check(parsed_manifest.get("theme_color") == "#090d10" and parsed_manifest.get("background_color") == "#090d10", "static: manifest colors should match graphite")
    check(parsed_manifest.get("display") == "standalone" and parsed_manifest.get("start_url") == "./" and any(i.get("sizes") == "512x512" for i in parsed_manifest.get("icons", [])), "static: PWA manifest capabilities regressed")
    check('"version": "1.1.0"' in package, "static: package version should be updated with the UI release")
    for word in ["离线", "取景", "景深", "ND", "浏览器验收", "8810"]:
        check(word in readme, f"static: README should document {word}")
    check(readme.lstrip().startswith("# "), "static: README needs a positioned title")
    # Checked-in previews must be viewport captures, never old full-page strips.
    for name, max_height in [("framecalc-desktop.png", 1000), ("framecalc-mobile.png", 900), ("framecalc-guide-desktop.png", 1000), ("framecalc-guide-mobile.png", 900)]:
        path = ROOT / "docs/screenshots" / name
        check(path.is_file(), f"static: docs/screenshots/{name} is missing")
        width, height = png_size(path)
        check(height <= max_height, f"static: {name} is {width}x{height}; previews must not be long full-page screenshots")
        if name == "framecalc-desktop.png":
            check(width == 1440 and height == 900, f"static: desktop preview should be a 1440x900 viewport capture, got {width}x{height}")
        if name in ("framecalc-mobile.png",):
            check(width == 390 and height == 844, f"static: mobile preview should be a 390x844 viewport capture, got {width}x{height}")
        if name.startswith("framecalc-guide"):
            check(width in (1440, 390) and height == (900 if width == 1440 else 844), f"static: guide preview dimensions are wrong: {width}x{height}")
    for link in re.findall(r"\]\((docs/screenshots/[^)]+)\)", readme):
        check((ROOT / link).is_file(), f"static: README links to a missing screenshot {link}")


def run_group(name: str, fn, failures: list[tuple[str, str]]) -> None:
    started = time.monotonic()
    try:
        fn()
    except Exception as error:  # noqa: BLE001 - report every failed assertion and keep going
        failures.append((name, f"{type(error).__name__}: {error}"))
        print(f"[FAIL] {name}: {type(error).__name__}: {error}", flush=True)
        if os.environ.get("FRAMECALC_TRACE"):
            traceback.print_exc()
    else:
        print(f"[PASS] {name} ({time.monotonic() - started:.1f}s)", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default=os.environ.get("FRAMECALC_BASE_URL"))
    parser.add_argument("--out-dir", default=os.environ.get("FRAMECALC_REVIEW_DIR", str(DEFAULT_OUT)))
    parser.add_argument("--port", type=int, default=8810)
    args = parser.parse_args()
    out = Path(args.out_dir)
    if not out.is_absolute():
        out = ROOT / out
    out.mkdir(parents=True, exist_ok=True)

    server = None
    base = (args.base_url or f"http://127.0.0.1:{args.port}").rstrip("/")
    if not args.base_url:
        try:
            server = start_server(args.port)
        except OSError as error:
            print(f"Could not start acceptance server on 127.0.0.1:{args.port}: {error}", file=sys.stderr)
            return 2
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            try:
                with urllib.request.urlopen(base + "/", timeout=1) as response:
                    if response.status == 200:
                        break
            except OSError:
                time.sleep(0.1)
        else:
            server.shutdown()
            print("Acceptance server did not become ready", file=sys.stderr)
            return 2
        print(f"[INFO] serving {ROOT} at {base}", flush=True)

    failures: list[tuple[str, str]] = []
    executable = os.environ.get("FRAMECALC_CHROME")
    try:
        with sync_playwright() as playwright:
            try:
                if executable:
                    browser = playwright.chromium.launch(executable_path=executable, headless=True)
                else:
                    try:
                        browser = playwright.chromium.launch(channel="chrome", headless=True)
                    except PlaywrightError:
                        browser = playwright.chromium.launch(headless=True)
            except Exception as error:  # noqa: BLE001
                print(f"Could not launch Chrome/Chromium for acceptance: {error}", file=sys.stderr)
                return 2
            try:
                groups = [
                    ("static delivery contract", static_contract),
                    ("desktop 1440 first screen", lambda: desktop_first_screen(browser, base, out)),
                    ("desktop 1440 tool intro dialog", lambda: desktop_intro_dialog(browser, base, out)),
                    ("calculator regression", lambda: calculator_regression(browser, base)),
                    ("mobile 390 first screen and modes", lambda: mobile_first_screen(browser, base, out)),
                    ("mobile 390 tool intro dialog", lambda: mobile_intro_dialog(browser, base)),
                    ("guide desktop and mobile", lambda: guide_review(browser, base, out)),
                    ("offline PWA and cache version", lambda: offline_pwa(browser, base)),
                ]
                for name, fn in groups:
                    run_group(name, fn, failures)
            finally:
                browser.close()
    finally:
        if server is not None:
            server.shutdown()
            server.server_close()

    total = len(groups)
    passed = total - len(failures)
    print(f"\nAcceptance: {passed}/{total} groups passed; review artifacts in {out}")
    if failures:
        print("Failed groups:")
        for name, message in failures:
            print(f"  - {name}: {message}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
