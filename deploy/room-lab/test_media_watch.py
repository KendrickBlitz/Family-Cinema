import importlib.util
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location("watch", Path(__file__).with_name("media-watch.py"))
watch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(watch)
healthy = ("203.0.113.1", False, False, False)
changed = ("203.0.113.1", False, True, True)


class TlsTests(unittest.TestCase):
    def test_tls_is_opt_in_and_only_checked_when_probing(self):
        with patch.object(watch, "verify_tls") as handshake, patch.object(watch, "run") as run:
            run.side_effect = ["idle", "", "verified", "443", "verified"]
            self.assertEqual(watch.service("idle", healthy[0]), "idle")
            self.assertEqual(watch.service("probe", healthy[0]), "verified")
            self.assertNotIn(watch.HOST, run.call_args.args)
            handshake.assert_not_called()
            self.assertEqual(watch.service("probe", healthy[0]), "verified")
            handshake.assert_called_once()
            self.assertEqual(run.call_args.args[-1], watch.HOST)

    def test_bad_certificate_never_causes_restart(self):
        with patch.object(watch, "inspect", return_value=healthy), patch.object(watch, "repair") as fix, \
             patch.object(watch, "verify_tls", side_effect=watch.ssl.SSLError), \
             patch.object(watch, "run", side_effect=["idle", "443"]):
            with self.assertRaises(watch.ssl.SSLError):
                watch.tick({}, 10000, Mock())
            fix.assert_not_called()


class WatchTests(unittest.TestCase):
    def setUp(self):
        self.state = {}
        self.snap = changed
        self.busy = False
        self.fix = Mock(side_effect=self.apply)
        patches = patch.multiple(watch, inspect=lambda: self.snap, repair=self.fix, service=self.service)
        patches.start()
        self.addCleanup(patches.stop)

    def service(self, action, ip):
        if self.busy:
            return "busy"
        return "idle" if action == "idle" else "verified"

    def apply(self, *args):
        self.snap = healthy

    def tick(self, n):
        return watch.tick(self.state, 10000+n, lambda _: None)

    def test_address_change_and_flapping(self):
        self.assertEqual(self.tick(0), "confirming")
        self.snap = healthy
        self.assertEqual(self.tick(60), "verified")
        self.fix.assert_not_called()
        self.snap = changed
        self.assertEqual(self.tick(120), "confirming")
        self.assertEqual(self.tick(180), "repaired")
        self.assertEqual(self.tick(240), "ok")
        self.fix.assert_called_once_with(*changed)

    def test_in_use_and_just_entered(self):
        self.busy = True
        self.assertEqual(self.tick(0), "busy-deferred")
        self.busy = False
        self.tick(60)
        with patch.object(watch, "service", side_effect=["idle","busy"]):
            self.assertEqual(self.tick(120), "changed-deferred")
        self.fix.assert_not_called()

    def test_missing_mapping_only(self):
        self.snap = (healthy[0], True, False, False)
        self.tick(0)
        self.tick(60)
        self.fix.assert_called_once_with(healthy[0], True, False, False)

    def test_failed_restart_after_env_changed(self):
        self.snap = (healthy[0], False, False, True)
        self.tick(0)
        self.assertEqual(self.tick(60), "repaired")
        self.snap = changed
        self.tick(120)
        self.assertEqual(self.tick(180), "cooldown")
        self.fix.assert_called_once()

    def test_dns_or_gateway_failure_never_repairs(self):
        self.tick(0)
        with patch.object(watch,"inspect",side_effect=ValueError("DDNS")):
            self.assertRaises(ValueError,self.tick,60)
        self.fix.assert_not_called()


if __name__ == "__main__":
    unittest.main()
