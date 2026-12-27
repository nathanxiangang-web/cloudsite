"""Run with python3 -B -m unittest discover -s test -p test_configure_traefik.py."""
from contextlib import redirect_stdout
from importlib.util import module_from_spec, spec_from_file_location
from io import BytesIO, StringIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


deploy = Path(__file__).resolve().parents[1] / 'deploy'
spec = spec_from_file_location('configure_traefik', deploy / 'configure-traefik.py')
script = module_from_spec(spec)
spec.loader.exec_module(script)


def response(data, code=200):
    result = BytesIO(json.dumps({'code': code, 'data': data}).encode())
    result.status = 200
    return result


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
        self.password = patch.object(script, 'getpass', return_value='fixture-password').start()
        self.http = patch.object(script, 'HTTPSConnection').start().return_value
        self.http.getresponse.side_effect = [
            response({'token': 'fixture-token'}), response({'total': 0, 'content': None})
        ]
        self.output = StringIO()
        self.args = ('https://example.org', 'edge-proxy', 'reader')

    def configure(self, *args, answers=()):
        with patch('builtins.input', side_effect=answers), redirect_stdout(self.output):
            script.configure(*args)

    def settings(self):
        return dict(line.split('=', 1) for line in self.env.read_text(encoding='utf-8').splitlines()
                    if line and not line.startswith('#'))

    def test_fresh_setup_reprompts_and_defaults_to_review(self):
        self.configure(answers=['http://invalid', 'bad..domain', 'Example.org/', 'bad name', 'edge-proxy', '0', ''])
        settings = self.settings()
        self.assertEqual(settings['PUBLIC_ORIGIN'], self.args[0])
        self.assertEqual(settings['CLOUDSITE_INGRESS_NETWORK'], 'edge-proxy')
        self.assertEqual(settings['CLOUDSITE_AUTO_PUBLISH'], 'false')
        self.assertGreaterEqual(len(settings['ADMIN_PASSWORD']), 12)
        self.password.assert_not_called()
        self.http.request.assert_not_called()
        self.assertEqual(list(self.login.parent.iterdir()), [])
        self.chown.assert_any_call(self.login.parent, 0, 1000)
        self.chown.assert_any_call(self.base / 'state', 1000, 1000)
        output = self.output.getvalue()
        self.assertNotIn(settings['ADMIN_PASSWORD'], output)
        self.assertIn('--build', output)
        self.assertIn('https://example.org/admin', output)
        self.assertIn('映射目录', output)
        if os.name == 'posix':
            self.assertEqual(self.env.stat().st_mode & 0o777, 0o600)
            self.assertEqual(self.login.parent.stat().st_mode & 0o777, 0o710)
            self.assertEqual((self.base / 'state').stat().st_mode & 0o777, 0o700)

    def test_automatic_publication_and_rerun_preserve_admin_password(self):
        self.configure(answers=[*self.args[:2], '2'])
        before = self.settings()
        self.assertEqual(before['CLOUDSITE_AUTO_PUBLISH'], 'true')
        self.configure(answers=['', '', '1'])
        self.assertEqual(self.settings(), dict(before, CLOUDSITE_AUTO_PUBLISH='false'))
        self.assertFalse(self.login.exists())

    def test_legacy_arguments_and_reconfiguration_preserve_existing_values(self):
        self.configure(*self.args)
        before = self.settings()
        self.assertEqual(json.loads(self.http.request.call_args.args[2])['path'], '/软件')
        original = self.login.read_bytes()
        saved = json.loads(original)
        self.assertEqual(saved['username'], 'reader')
        self.assertRegex(saved['password'], '^[a-f0-9]{64}$')
        if os.name == 'posix':
            self.assertEqual(self.login.stat().st_mode & 0o777, 0o600)
        with self.env.open('a', encoding='utf-8') as target:
            target.write('# local settings\nCLOUDSITE_IMAGE=vendor/cloudsite:stable\nCUSTOM=a=b\n')
        self.configure(answers=['', '', ''])
        self.assertEqual(self.settings(), dict(before, CLOUDSITE_IMAGE='vendor/cloudsite:stable', CUSTOM='a=b'))
        self.assertEqual(self.login.read_bytes(), original)
        self.password.assert_called_once()
        for secret in ('fixture-password', 'fixture-token', before['ADMIN_PASSWORD'], saved['password']):
            self.assertNotIn(secret, self.output.getvalue())
        self.assertIn('# local settings', self.env.read_text(encoding='utf-8'))
        self.assertIn('--no-build', self.output.getvalue())

    def test_failed_directory_check_preserves_configuration_and_login(self):
        self.configure(*self.args)
        before = self.env.read_bytes(), self.login.read_bytes()
        self.http.getresponse.side_effect = [
            response({'token': 'new-token'}), response({'error': 'private-data'}, code=401)
        ]
        with self.assertRaisesRegex(SystemExit, '读取目录失败') as error:
            self.configure('https://alternate.org', 'different', 'reader2')
        self.assertNotIn('private-data', str(error.exception))
        self.assertEqual((self.env.read_bytes(), self.login.read_bytes()), before)

    def test_invalid_response_or_unavailable_password_prompt_writes_nothing(self):
        for failure in (response({}), response({}, code=401), TimeoutError('private-data')):
            self.http.getresponse.side_effect = [failure]
            with self.assertRaises(SystemExit) as error:
                self.configure(*self.args)
            self.assertNotIn('private-data', str(error.exception))
        self.password.side_effect = script.GetPassWarning()
        with self.assertRaisesRegex(SystemExit, '交互式终端'):
            self.configure(*self.args)
        self.assertFalse(self.env.exists())
        self.assertFalse(self.login.exists())

    def test_unsafe_arguments_and_existing_lan_config_do_not_prompt_for_password(self):
        for args in [('https://example.org/path', 'edge', 'reader'),
                     (self.args[0], 'edge\nOTHER=bad', 'reader'), (self.args[0], 'edge', ' ')]:
            with self.assertRaises(SystemExit):
                self.configure(*args)
        config = (self.base / '.env.example').read_bytes().replace(b'OPENLIST_TOKEN=', b'OPENLIST_TOKEN=test')
        self.env.write_bytes(config)
        with self.assertRaisesRegex(SystemExit, '独立的部署目录'):
            self.configure()
        self.assertEqual(self.env.read_bytes(), config)
        self.password.assert_not_called()
        self.http.request.assert_not_called()


if __name__ == '__main__':
    unittest.main()
