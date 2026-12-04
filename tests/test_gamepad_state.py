import time
import unittest

from altair_core.base_behavior import GamepadState


class GamepadButtonEdgeTests(unittest.TestCase):
    def setUp(self):
        self.gamepad = GamepadState()

    def set_button(self, pressed):
        self.gamepad.buttons[0] = pressed
        self.gamepad.last_updated = time.monotonic()

    def test_detects_one_edge_per_press(self):
        self.set_button(False)
        self.assertFalse(self.gamepad.was_pressed(0, "button-block"))

        self.set_button(True)
        self.assertTrue(self.gamepad.was_pressed(0, "button-block"))
        self.assertFalse(self.gamepad.was_pressed(0, "button-block"))

        self.set_button(False)
        self.assertFalse(self.gamepad.was_pressed(0, "button-block"))
        self.set_button(True)
        self.assertTrue(self.gamepad.was_pressed(0, "button-block"))

    def test_each_block_tracks_its_own_edge(self):
        self.set_button(False)
        self.assertFalse(self.gamepad.was_pressed(0, "first-block"))
        self.assertFalse(self.gamepad.was_pressed(0, "second-block"))

        self.set_button(True)
        self.assertTrue(self.gamepad.was_pressed(0, "first-block"))
        self.assertTrue(self.gamepad.was_pressed(0, "second-block"))


if __name__ == "__main__":
    unittest.main()
