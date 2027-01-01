"""Synthetic UI Automator dumps for the emulator pairing check."""
from pathlib import Path
import runpy
import unittest

check = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/android-smoke.py"))["check_screen"]
title = """<node package="android" resource-id="android:id/alertTitle" text="Pixel Launcher isn’t responding"/>"""
button = """<node package="android" resource-id="android:id/aerr_wait" text="Wait"
  clickable="true" enabled="true" bounds="[12,350][302,420]"/>"""
pairing = '<node package="ai.hassanraza.swarmhq" text="Connect your phone"/>'


def screen(*nodes):
    return check("<hierarchy>" + "".join(nodes) + "</hierarchy>")


class EmulatorScreen(unittest.TestCase):
    def test_cold_link_requires_both_labels_from_swarm_and_no_blocking_dialog(self):
        link = '<node package="ai.hassanraza.swarmhq" text="Task link received. Pair this phone first."/>'
        self.assertEqual(screen(pairing, link), "linked")
        self.assertEqual(screen(link), "unknown")
        self.assertEqual(screen(pairing, link.replace("ai.hassanraza.swarmhq", "other")), "pairing")
        self.assertEqual(screen(pairing, link, title, button), "wait 157 385")
        self.assertEqual(screen(pairing, link, title.replace("Pixel Launcher", "Swarm HQ"), button), "blocked")

    def test_pixel_launcher(self):
        self.assertEqual(screen(title, button), "wait 157 385")
        self.assertEqual(screen(title.replace("’", "'"), button, pairing), "wait 157 385")

    def test_never_dismiss_swarm_or_uncertain_errors(self):
        self.assertEqual(screen(title.replace("Pixel Launcher", "Swarm"), button, pairing), "blocked")
        self.assertEqual(screen(title, button, button), "blocked")
        self.assertEqual(screen(title, title.replace("Pixel Launcher", "Swarm HQ"), button), "blocked")
        self.assertEqual(screen(title, button.replace("true", "false")), "blocked")
        self.assertEqual(screen(title, button.replace("Wait", "Close app")), "blocked")
        self.assertEqual(screen(title, button.replace("302", "1")), "blocked")
        self.assertEqual(screen(title, button.replace('package="android"', 'package="other"')), "blocked")

    def test_pairing_requires_swarm(self):
        self.assertEqual(screen(pairing), "pairing")
        self.assertEqual(screen(pairing.replace("ai.hassanraza.swarmhq", "other")), "unknown")
        self.assertEqual(check("<incomplete"), "unknown")


if __name__ == "__main__":
    unittest.main()
