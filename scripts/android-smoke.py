"""Recognize an Android 15 Pixel Launcher stall on the disposable CI emulator."""
import re
import sys
import xml.etree.ElementTree as ET


def check_screen(xml):
    try:
        nodes = list(ET.fromstring(xml).iter("node"))
    except ET.ParseError:
        return "unknown"
    system = [node for node in nodes if node.get("package") == "android"]
    buttons = [node for node in system if node.get("resource-id") == "android:id/aerr_wait"]
    titles = [node.get("text", "").replace("’", "'").strip(". ") for node in system
              if node.get("resource-id") in ("android:id/alertTitle", "android:id/message")]
    if buttons or any("isn't responding" in title or "keeps stopping" in title for title in titles):
        if titles != ["Pixel Launcher isn't responding"] or len(buttons) != 1:
            return "blocked"
        button = buttons[0]
        if (button.get("text", "").lower() != "wait" or button.get("enabled") != "true"
                or button.get("clickable") != "true"):
            return "blocked"
        bounds = re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", button.get("bounds", ""))
        if bounds:
            x1, y1, x2, y2 = map(int, bounds.groups())
            if x2 > x1 and y2 > y1:
                return f"wait {(x1 + x2) // 2} {(y1 + y2) // 2}"
        return "blocked"
    if titles:
        return "blocked"
    text = " ".join(node.get("text", "").lower() for node in nodes
                    if node.get("package") == "ai.hassanraza.swarmhq")
    if "connect your phone" in text:
        return "linked" if "task link received" in text else "pairing"
    return "unknown"


if __name__ == "__main__":
    print(check_screen(sys.stdin.buffer.read()))
