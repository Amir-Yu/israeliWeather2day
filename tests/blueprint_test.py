"""The weather_warning blueprint: its templates, rendered against sample warning data.
Needs jinja2 and pyyaml (skipped when they are missing).
Run: python3 -m unittest discover -s tests -p '*_test.py'"""

import datetime
import os
import types
import unittest

try:
    import jinja2
    from jinja2.nativetypes import NativeEnvironment
    from jinja2.sandbox import ImmutableSandboxedEnvironment
    import yaml
except ImportError:  # pragma: no cover
    jinja2 = None

BLUEPRINT = os.path.join(
    os.path.dirname(__file__), "..", "blueprints", "automation", "weather_warning.yaml"
)


if jinja2:

    class _Loader(yaml.SafeLoader):
        pass

    # `!input name` is replaced by Home Assistant with the user's value; here it stays a marker.
    _Loader.add_constructor("!input", lambda loader, node: "<input:%s>" % node.value)

    class _SandboxedNative(ImmutableSandboxedEnvironment, NativeEnvironment):
        """Home Assistant renders in a sandbox; values come back as Python types."""


def w(type_, severity, level, frm="2026-12-14T08:00:00.000Z", to="2026-12-14T20:00:00.000Z", text="Rough sea"):
    return {"type": type_, "severity": severity, "level": level, "from": frm, "to": to, "title": "t", "text": text}


def state(warnings):
    return types.SimpleNamespace(state="Orange Warning: x", attributes={"warnings": warnings})


def _ha_env():
    env = _SandboxedNative()
    env.globals["as_timestamp"] = lambda s: datetime.datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()
    env.filters["timestamp_custom"] = lambda ts, fmt="%Y": datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).strftime(fmt)
    env.filters["bool"] = lambda v, default=False: v if isinstance(v, bool) else str(v).lower() in ("1", "true", "yes", "on")
    return env


@unittest.skipIf(jinja2 is None, "jinja2/pyyaml not installed")
class WeatherWarningBlueprintTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(BLUEPRINT, encoding="utf-8") as f:
            cls.bp = yaml.load(f, Loader=_Loader)
        cls.env = _ha_env()

    def render(self, template, **ctx):
        out = self.env.from_string(template).render(**ctx)
        return out

    def run_vars(self, old, new, min_level="orange"):
        """Render the blueprint's `variables:` in order, like Home Assistant does."""
        trigger = types.SimpleNamespace(from_state=None if old is None else state(old), to_state=state(new))
        ctx = {"trigger": trigger}
        for name, value in self.bp["variables"].items():
            if name == "min_level":
                value = min_level
            elif isinstance(value, str) and value.startswith("<input:"):
                value = ""
            elif isinstance(value, str):
                value = self.render(value, **ctx)
            ctx[name] = value
        return ctx

    def test_structure(self):
        self.assertEqual(self.bp["blueprint"]["domain"], "automation")
        self.assertEqual(set(self.bp["blueprint"]["input"]),
                         {"summary_entity", "min_level", "notify_services", "limit_hours", "active_from", "active_until", "silent_switch"})
        trig = self.bp["trigger"][0]
        self.assertEqual(trig["not_from"], ["unavailable", "unknown"])

    def test_new_warning_notifies_with_ims_text_and_end_time(self):
        v = self.run_vars([], [w("High Sea", "Orange Warning", "orange")])
        self.assertEqual(len(v["fresh"]), 1)
        self.assertEqual(v["title"], "Orange Warning: High Sea")
        self.assertIn("Orange Warning: High Sea (until Mon 20:00)", v["msg"])
        self.assertIn("Rough sea", v["msg"])

    def test_same_warnings_again_is_silent(self):
        ws = [w("High Sea", "Orange Warning", "orange")]
        self.assertEqual(len(self.run_vars(ws, ws)["fresh"]), 0)

    def test_below_chosen_level_is_ignored_and_yellow_works_when_chosen(self):
        new = [w("Strong Winds", "Yellow Warning", "yellow")]
        self.assertEqual(len(self.run_vars([], new, "orange")["fresh"]), 0)
        self.assertEqual(len(self.run_vars([], new, "yellow")["fresh"]), 1)
        self.assertEqual(len(self.run_vars([], [w("x", "Orange Warning", "orange")], "red")["fresh"]), 0)

    def test_raised_level_is_new(self):
        old = [w("High Sea", "Yellow Warning", "yellow")]
        new = [w("High Sea", "Orange Warning", "orange")]
        self.assertEqual(len(self.run_vars(old, new)["fresh"]), 1)

    def test_a_warning_ending_or_headline_shrinking_is_silent(self):
        a, b = w("High Sea", "Orange Warning", "orange"), w("Strong Winds", "Orange Warning", "orange")
        self.assertEqual(len(self.run_vars([a, b], [a])["fresh"]), 0)
        self.assertEqual(len(self.run_vars([a], [])["fresh"]), 0)

    def test_second_warning_added_notifies_only_for_the_new_one(self):
        a, b = w("High Sea", "Orange Warning", "orange"), w("Strong Winds", "Orange Warning", "orange")
        v = self.run_vars([a], [a, b])
        self.assertEqual([x["type"] for x in v["fresh"]], ["Strong Winds"])
        self.assertEqual(v["title"], "Orange Warning: Strong Winds")

    def test_two_new_warnings_one_notification(self):
        a, b = w("High Sea", "Orange Warning", "orange"), w("Strong Winds", "Red Warning", "red")
        v = self.run_vars([], [a, b])
        self.assertEqual(v["title"], "2 new weather warnings")
        self.assertIn("High Sea", v["msg"])
        self.assertIn("Strong Winds", v["msg"])

    def test_no_previous_state_and_missing_attribute_do_not_crash(self):
        self.assertEqual(len(self.run_vars(None, [w("High Sea", "Orange Warning", "orange")])["fresh"]), 1)
        trig = types.SimpleNamespace(from_state=types.SimpleNamespace(state="a", attributes={}),
                                     to_state=types.SimpleNamespace(state="b", attributes={}))
        ctx = {"trigger": trig, "allowed": ["orange", "red"]}
        self.assertEqual(self.render(self.bp["variables"]["fresh"], **ctx), [])

    def test_long_text_is_truncated(self):
        v = self.run_vars([], [w("High Sea", "Orange Warning", "orange", text="x" * 500)])
        self.assertLess(len(v["msg"]), 330)

    def test_conditions_render(self):
        ctx = {"fresh": [1], "trigger": types.SimpleNamespace(to_state=types.SimpleNamespace(state="Orange Warning: x")),
               "silent_switch": "", "limit_hours": False, "is_state": lambda e, s: False}
        for c in self.bp["condition"]:
            if c["condition"] == "template":
                self.assertIs(self.render(c["value_template"], **ctx), True)


if __name__ == "__main__":
    unittest.main()
