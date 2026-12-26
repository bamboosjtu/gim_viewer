from pathlib import Path
import io,json
import sys,tempfile,unittest
from contextlib import redirect_stdout
from unittest.mock import patch

TOOL=Path(__file__).resolve().parents[2]
REPO=TOOL.parent.parent
sys.path[:0]=[str(TOOL),str(TOOL/'assets/scripts')]
from converter import nav_bounds,convert,progress,stage_exports
from library import demo_runtime,node_runtime
from project_identity import describe_project

class ImportTests(unittest.TestCase):
    def test_progress_preserves_chinese_text_on_windows_legacy_stdout(self):
        message = '正在缓存 GIM'
        with io.TextIOWrapper(io.BytesIO(), encoding='cp1252') as stdout:
            with redirect_stdout(stdout):
                progress(0, message)
            line = stdout.buffer.getvalue().decode('ascii')
        self.assertTrue(line.startswith('@progress '))
        self.assertEqual(json.loads(line.removeprefix('@progress ')), {
            'step': 0, 'total': 8, 'text': message,
        })

    def test_large_station_is_not_rejected_or_cropped(self):
        self.assertEqual(nav_bounds({'files':[{'file':'layout.ifc','bounds':[-340,-307,-21,366,154,44]}]},[]),[-360,-327,386,174])

    def test_frozen_resources_never_fall_back_to_old_internal_paths(self):
        with patch('library.sys.frozen',True,create=True),patch('library.application_home',return_value=Path('bundle')):
            self.assertEqual(demo_runtime(),Path('bundle/demo'))
            self.assertEqual(node_runtime(),Path('bundle/runtime/node.exe'))

    def test_identity_reuses_import_sha_without_reading_payload_again(self):
        base=REPO/'tmp/gim-blender-import-unit';base.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=base) as directory:
            source=Path(directory)/'metadata.gim'
            source.write_bytes(b'GIMPKGS\0'+ '110kV'.encode()+b'\0'+bytes.fromhex('377abcaf271c')+b'ordinary metadata DTO')
            with patch('project_identity.hashlib.file_digest',side_effect=AssertionError('second source digest')):
                result=describe_project(source,source_sha256='a'*64)
            self.assertEqual(result['sourceSha256'],'a'*64)
            self.assertEqual(result['displayName'],'110千伏变电站#aaaaaa')

    def test_missing_web_template_fails_before_geometry_work(self):
        base=REPO/'tmp/gim-blender-import-unit';base.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=base) as directory:
            home=Path(directory);source=home/'metadata.gim';source.write_bytes(b'cache identity DTO')
            with patch('converter.demo_runtime',return_value=home/'missing-demo'),patch('converter.find_blender') as engine:
                with self.assertRaisesRegex(FileNotFoundError,'demo/index.html'):convert(home,source)
                engine.assert_not_called()

    def test_missing_export_does_not_replace_a_published_result(self):
        base = REPO / 'tmp/gim-blender-import-unit'
        base.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=base) as directory, patch.dict('os.environ'):
            home = Path(directory)
            (home/'result').mkdir()
            previous = home/'result/project.blend'
            previous.write_bytes(b'previous')
            work = home/'work'
            (work/'build/project.blend').mkdir(parents=True)
            (work/'build/project.glb').write_bytes(b'glb')
            with patch('converter.python_stage'), self.assertRaisesRegex(FileNotFoundError, 'project.blend'):
                stage_exports(work, demo_runtime())
            self.assertEqual(previous.read_bytes(), b'previous')

    def test_export_stages_only_the_public_web_copy_and_requested_files(self):
        base = REPO / 'tmp/gim-blender-import-unit'
        base.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=base) as directory:
            work = Path(directory)
            build = work / 'build'
            build.mkdir()
            for suffix in ['glb', 'blend']:
                (build / ('project.' + suffix)).write_bytes(suffix.encode())
            for name, fields in {
                'profile': dict(slug='project', source='fixture', start=[0, 0, 0]),
                'ifc_scene': dict(doors=[], counts=dict(triangles=0)),
                'gim_scene': dict(stats=dict(tris=0, unsupported=0), chunks=[]),
                'nav': dict(bounds=[0, 0, 1, 1]),
            }.items():
                data = dict(coordinateSystem='source-z-up-metres-v2', **fields)
                (build / (name + '.json')).write_text(json.dumps(data), encoding='utf-8')
            (build / 'gim_scene.bin').write_bytes(b'')
            with patch.dict('os.environ', GIM_BLENDER_BUILD=str(build),
                            GIM_BLENDER_PROFILE=str(build/'profile.json'), GIM_BLENDER_SKIP_RENDERS='1'):
                result = stage_exports(work, demo_runtime())
            self.assertEqual((result/'project.blend').read_bytes(), b'blend')
            self.assertEqual((result/'project.glb').read_bytes(), b'glb')
            self.assertEqual((result/'web/assets/world.glb').read_bytes(), b'glb')
            self.assertTrue((result/'web/assets/scene.json').is_file())
            self.assertTrue((result/'web/index.html').is_file())
            for extra in ['build/project.glb', 'build/project.blend', 'web', 'result']:
                self.assertFalse((work/extra).exists(), extra)
            self.assertFalse((result/'web/assets/project.glb').exists())
            self.assertFalse((result/'web/shots').exists())
            draco = result / 'web/vendor/jsm/libs/draco'
            self.assertFalse((draco/'draco_encoder.js').exists())
            for decoder in ['draco_decoder.js', 'draco_decoder.wasm', 'draco_wasm_wrapper.js']:
                self.assertTrue((draco/decoder).is_file(), decoder)

if __name__=='__main__':unittest.main()
