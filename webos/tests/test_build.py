"""The CSP packaging parser must work with Python 3.14's HTMLParser attributes."""
import importlib.util
import json
import os
from unittest import mock
from pathlib import Path
import unittest
import tempfile

spec = importlib.util.spec_from_file_location('gridcraft_build', Path(__file__).resolve().parents[1] / 'build.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class InlineModuleTests(unittest.TestCase):
    def test_source_prefixes_put_specific_remaps_after_parent(self):
        base=Path.home()/'test'
        flags=module.source_prefixes({'CARGO_HOME':base/'cargo'}, base/'target', base/'fonts')
        self.assertEqual(flags[0],f'--remap-path-prefix={Path.home()}=/webos/home')
        for name in ('cargo','target','fonts'):
            self.assertIn(f'--remap-path-prefix={base/name}=/webos/{name}',flags)

    def test_declared_font_notices_are_copied_despite_nonstandard_filenames(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root/'licenses'
            source.mkdir()
            expected = ['egui-UFL.txt', 'egui-OFL.txt', 'egui-Hack-Regular.txt']
            for name in expected:
                (source/name).write_text('Required notice: '+name)
            output = root/'notices'
            module.copy_licence_documents(source, output, declared_licence_directory=True)
            self.assertEqual(sorted(p.name for p in (output/'licenses').iterdir()), sorted(expected))
            for name in expected:
                self.assertEqual((output/'licenses'/name).read_bytes(), (source/name).read_bytes())

    def test_notice_packaging_never_copies_git_metadata(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary);source=root/'fonts';(source/'.git').mkdir(parents=True)
            (source/'.git/LICENSE.txt').write_text('private repository metadata')
            (source/'LICENSE.txt').write_text('redistribution notice')
            module.copy_licence_documents(source,root/'notices')
            self.assertFalse((root/'notices/fonts/.git').exists())
            self.assertEqual((root/'notices/fonts/LICENSE.txt').read_text(),'redistribution notice')

    def test_hosted_initializer_and_css_are_external(self):
        html=(module.ROOT/'webos/index.html').read_text()
        self.assertIn('<script type="module" src="./bootstrap.mjs"></script>',html)
        self.assertNotIn('<script>',html)
        self.assertNotIn('<style>',html)
        self.assertIn('./browser.css',html)

    def test_modified_source_excludes_restricted_marks_and_keeps_permitted_icon(self):
        self.assertEqual(list((module.ROOT/'docs/brand').glob('artcraft-*')),[])
        self.assertTrue((module.ROOT/'docs/brand/LICENSE-brand.txt').is_file())
        self.assertTrue((module.ROOT/'assets/app-icon/gridcraft.svg').is_file())
        for name in ['README.md','ATTRIBUTION.md','NOTICE']:
            text=(module.ROOT/name).read_text()
            self.assertNotIn('docs/brand/artcraft-logo',text)
            self.assertNotIn('docs/brand/artcraft-mark',text)
        self.assertIn('contributors_ui', (module.ROOT/'crates/ui-egui/src/dialogs/about.rs').read_text())

    def test_output_refuses_source_and_repository_paths(self):
        with self.assertRaisesRegex(ValueError,'outside source'):
            module.external(module.ROOT/'output')
        with self.assertRaisesRegex(ValueError,'outside source'):
            module.external(module.ROOT.parent)


class BrowserProfileTests(unittest.TestCase):
    def build(self, *options, inherited=None):
        # Exercise argument parsing, compiler commands, packaging and receipt without running Cargo.
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            output, target, fonts = base/'site', base/'target', base/'fonts'
            fonts.mkdir()
            argv = ['build.py', '--output', str(output), '--target-dir', str(target), '--fonts', str(fonts)]
            for name in ('craft-libs', 'egui', 'winit', 'winprint'):
                argv.extend(['--'+name+'-origin', str(base/name)])
            env = {'HOME': str(base/'home'), 'CARGO_HOME': str(base/'cargo'), **(inherited or {})}
            pin = (module.ROOT/'webos/craft-fonts.rev').read_text().strip()

            def git(root, *args):
                if args == ('rev-parse', '--is-bare-repository'):
                    return 'true'
                if args == ('rev-parse', 'HEAD'):
                    return pin if root == fonts else 'a'*40
                self.assertIn(args[0], ('status', 'cat-file'))
                return ''

            def run(argv, **kwargs):
                if argv[0] == 'wasm-bindgen':
                    (output/'gridcraft_bg.wasm').write_bytes(b'test fixture')

            def read(argv, **kwargs):
                if argv[:2] == ['cargo', 'run']:
                    self.assertEqual(argv, ['cargo','run','--locked','--offline','--quiet',
                                            '-p','gridcraft-mcp','--example','webos_registry'])
                    return b'[{"name":"read_range"}]'
                if argv[0] == 'rustup':
                    return '/rustup/bin/'+argv[-1]
                return 'wasm-bindgen 0.2.129' if argv[0] == 'wasm-bindgen' else 'test version'

            with (mock.patch('sys.argv', argv+list(options)), mock.patch.dict(os.environ, env, clear=True),
                  mock.patch.object(module, 'git', side_effect=git), mock.patch.object(os, 'umask'),
                  mock.patch.object(module.shutil, 'disk_usage', return_value=mock.Mock(free=12*1024**3)),
                  mock.patch.object(module.subprocess, 'check_output', side_effect=read),
                  mock.patch.object(module.subprocess, 'run', side_effect=run) as commands,
                  mock.patch('builtins.print')):
                module.main()
                build, bindgen = commands.call_args_list
                receipt = json.loads((output/'component-build.json').read_bytes())
                self.assertEqual(receipt['sourceCommit'], 'a'*40)
                self.assertEqual(receipt['packagingSourceCommit'], receipt['sourceCommit'])
                self.assertEqual(receipt['buildInputs']['fonts']['commit'], pin)
                self.assertEqual(json.loads((output/'mcp-tools.json').read_bytes()), [{'name':'read_range'}])
                config = build.kwargs['env']
                self.assertEqual(config['CARGO_NET_OFFLINE'], 'true')
                self.assertEqual(config['CARGO_ENCODED_RUSTFLAGS'].split('\x1f'),
                                 module.source_prefixes(config, target, fonts))
                self.assertEqual(build.args[0], ['cargo', 'build'] + (['--release'] if receipt['profile'] == 'release' else []) +
                                 ['--locked','--offline','-p','gridcraft-web','--target','wasm32-unknown-unknown'])
                directory = 'release' if receipt['profile'] == 'release' else 'debug'
                flags = ['--remove-name-section'] if receipt['profile'] == 'release' else []
                self.assertEqual(bindgen.args[0], ['wasm-bindgen', '--target', 'web', *flags,
                                 '--out-name', 'gridcraft', '--out-dir', str(output),
                                 str(target/'wasm32-unknown-unknown'/directory/'gridcraft-web.wasm')])
                return receipt

    def test_development_is_still_the_default(self):
        original = self.build()
        self.assertEqual(original['profile'], 'development')
        self.assertIs(original['tools']['buildConfiguration']['removeNameSection'], False)
        self.assertEqual(original['tools']['buildConfiguration']['incremental'], '1')
        self.assertEqual(self.build('--profile', 'development'), original)

    def test_release_uses_manifest_and_discards_external_overrides(self):
        receipt = self.build('--profile', 'release', inherited={
            'CARGO_PROFILE_RELEASE_OPT_LEVEL':'0', 'CARGO_PROFILE_RELEASE_LTO':'off',
            'CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_DEBUG':'true', 'CARGO_PROFILE_DEV_DEBUG':'2',
            'CARGO_INCREMENTAL':'1', 'RUSTFLAGS':'-Copt-level=0'})
        self.assertEqual(receipt['profile'], 'release')
        config = receipt['tools']['buildConfiguration']
        self.assertIs(config['removeNameSection'], True)
        self.assertEqual(config['incremental'], '0')
        self.assertEqual(config['profileOverrides'], {'CARGO_PROFILE_DEV_DEBUG':'0'})

    def test_release_rejects_external_profile_config_and_includes(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            config = base/'.cargo'/'config.toml'
            config.parent.mkdir()
            home = base/'cargo'
            home.mkdir()
            with mock.patch.object(module, 'ROOT', base/'source'):
                config.write_text('[net]\noffline = true\n')
                module.check_release_config(home)
                (home/'config').write_text('[profile.release.package."*"]\nopt-level = 0\n')
                with self.assertRaisesRegex(ValueError, 'profile'):
                    module.check_release_config(home)
                (home/'config').unlink()
                config.write_text('include = ["other.toml"]\n')
                with self.assertRaisesRegex(ValueError, 'include'):
                    module.check_release_config(home)

    def test_release_rejects_mismatched_compiled_source_before_packaging(self):
        with mock.patch.object(module, 'git', return_value='a'*40):
            with self.assertRaisesRegex(ValueError, 'source'):
                module.finalize(None, None, {}, compiled_source_commit='b'*40, profile='release')


if __name__ == '__main__':
    unittest.main()
