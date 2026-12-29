"""Run with python3 -B -m unittest discover -s test -p test_configure_traefik.py."""
from contextlib import redirect_stdout
from importlib.util import module_from_spec, spec_from_file_location
from io import StringIO
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


deploy = Path(__file__).resolve().parents[1] / 'deploy'
spec = spec_from_file_location('configure_traefik', deploy / 'configure-traefik.py')
script = module_from_spec(spec)
spec.loader.exec_module(script)


class ConfigureTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.env = self.base / '.env'
        self.login = self.base / 'private' / 'openlist-login.json'
        (self.base / '.env.example').write_bytes((deploy / '.env.example').read_bytes())
        self.addCleanup(os.umask, os.umask(0o077))
        self.addCleanup(patch.stopall)
        patch.object(script, '__file__', str(self.base / 'configure-traefik.py')).start()
        patch.object(os, 'geteuid', return_value=0, create=True).start()
        self.chown = patch.object(os, 'chown', create=True).start()
        self.output = StringIO()
        self.args = ('https://example.org', 'edge-proxy')

    def configure(self, *args, answers=()):
        with patch('builtins.input', side_effect=answers), redirect_stdout(self.output):
            script.configure(*args)

    def settings(self):
        return dict(line.split('=', 1) for line in self.env.read_text(encoding='utf-8').splitlines()
                    if line and not line.startswith('#'))

    def test_fresh_setup_reprompts_and_defaults_to_review(self):
        self.configure(answers=['http://invalid', 'bad..domain', 'Example.org/', 'bad name', 'edge-proxy'])
        settings = self.settings()
        self.assertEqual(settings['PUBLIC_ORIGIN'], self.args[0])
        self.assertEqual(settings['CLOUDSITE_INGRESS_NETWORK'], 'edge-proxy')
        self.assertEqual(settings['CLOUDSITE_AUTO_PUBLISH'], 'false')
        self.assertGreaterEqual(len(settings['ADMIN_PASSWORD']), 12)
        self.assertNotIn('OPENLIST_TOKEN', settings)
        self.assertNotIn('OPENLIST_ROOT', settings)
        self.assertEqual(list(self.login.parent.iterdir()), [])
        self.chown.assert_any_call(self.login.parent, 0, 1000)
        self.chown.assert_any_call(self.base / 'state', 1000, 1000)
        output = self.output.getvalue()
        self.assertNotIn(settings['ADMIN_PASSWORD'], output)
        self.assertIn('--build', output)
        self.assertIn('https://example.org/admin', output)
        self.assertIn('OpenList', output)
        if os.name == 'posix':
            self.assertEqual(self.env.stat().st_mode & 0o777, 0o600)
            self.assertEqual(self.login.parent.stat().st_mode & 0o777, 0o710)
            self.assertEqual((self.base / 'state').stat().st_mode & 0o777, 0o700)

    def test_rerun_preserves_existing_password_legacy_file_and_custom_keys(self):
        self.configure(*self.args)
        before = self.settings()
        original = b'{"username":"reader","password":"fixture-hash"}'
        self.login.write_bytes(original)
        with self.env.open('a', encoding='utf-8') as target:
            target.write('# local settings\nCLOUDSITE_IMAGE=vendor/cloudsite:stable\nCUSTOM=a=b\n')
        self.configure(answers=['', ''])
        self.assertEqual(self.settings(), dict(before, CLOUDSITE_IMAGE='vendor/cloudsite:stable', CUSTOM='a=b'))
        self.assertEqual(self.login.read_bytes(), original)
        self.assertNotIn(before['ADMIN_PASSWORD'], self.output.getvalue())
        self.assertNotIn('fixture-hash', self.output.getvalue())
        self.assertIn('# local settings', self.env.read_text(encoding='utf-8'))
        self.assertIn('--no-build', self.output.getvalue())

    def test_invalid_values_do_not_replace_settings(self):
        for args in [('https://example.org/path', 'edge'), (self.args[0], 'edge\nOTHER=bad')]:
            with self.assertRaises(SystemExit):
                self.configure(*args)
        self.assertFalse(self.env.exists())
        for line in ['ADMIN_PASSWORD=short', 'OPENLIST_TOKEN=test', 'CLOUDSITE_PROXY_SECRET=test', 'A=1\nA=2']:
            self.env.write_text(line, encoding='utf-8')
            with self.assertRaises(SystemExit):
                self.configure(*self.args)
            self.assertEqual(self.env.read_text(encoding='utf-8'), line)


if __name__ == '__main__':
    unittest.main()
