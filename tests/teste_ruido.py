"""Redução de ruído do microfone com sinais sintéticos: corta o chiado, mantém a voz e não desloca o áudio."""

import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from gravatela import ruido
from gravatela.codificador import Mixer
from gravatela.ruido import RedutorRuido

TAXA = 48000


def chiado(segundos: float, amplitude: float = 600) -> np.ndarray:
    return np.random.default_rng(0).normal(0, amplitude, round(segundos * TAXA))


def voz(segundos: float) -> np.ndarray:
    """Vogal sintética: pulsos de 120 Hz com três ressonâncias, em sílabas de 0,25 s.

    A cada 3 s, 2 s de fala e 1 s de pausa (a rede leva uns décimos para fechar depois da voz).
    """
    n = round(segundos * TAXA)
    t = np.arange(n) / TAXA
    tom = 120 + 10 * np.sin(2 * np.pi * 0.7 * t)
    pulsos = np.diff(np.floor(np.cumsum(tom) / TAXA), prepend=0)
    k = np.arange(2400) / TAXA
    resposta = sum(g * np.exp(-k * b) * np.sin(2 * np.pi * f * k)
                   for f, b, g in ((700, 400, 1), (1200, 500, 0.6), (2600, 700, 0.3)))
    tamanho = n + len(resposta)
    onda = np.fft.irfft(np.fft.rfft(pulsos, tamanho) * np.fft.rfft(resposta, tamanho), tamanho)[:n]
    onda *= np.clip(np.sin(2 * np.pi * 2 * t) * 4, 0, 1) * (t % 3 < 2)
    return onda / np.abs(onda).max() * 12000


def na_pausa(n: int) -> np.ndarray:
    """Máscara do miolo das pausas de `voz`."""
    t = np.arange(n) / TAXA % 3
    return (t > 2.4) & (t < 2.95)


def estereo(x: np.ndarray) -> np.ndarray:
    return np.repeat(np.clip(x, -32768, 32767).astype(np.int16)[:, None], 2, axis=1)


def passar(r: RedutorRuido, pcm: np.ndarray, bloco: int = 960) -> np.ndarray:
    return np.concatenate([r.processar(pcm[i:i + bloco]) for i in range(0, len(pcm), bloco)])


def deslocamento(referencia: np.ndarray, x: np.ndarray, maximo: int = 4800) -> int:
    n = 2 * max(len(referencia), len(x))
    c = np.fft.irfft(np.fft.rfft(x, n) * np.conj(np.fft.rfft(referencia, n)), n)
    return int(np.argmax(np.concatenate([c[-maximo:], c[:maximo]]))) - maximo


class TesteRedutor(unittest.TestCase):
    def test_chiado_cai_e_voz_fica(self):
        v = voz(6)
        saida = passar(RedutorRuido(), estereo(v + chiado(6)))[:, 0].astype(float)
        self.assertLess(saida[na_pausa(len(saida))].std(), 600 / 5)  # pelo menos 14 dB a menos
        fala = np.convolve(np.abs(v), np.ones(2400) / 2400, "same")[:len(saida)] > 1000
        ganho = saida[fala].std() / v[:len(saida)][fala].std()
        self.assertAlmostEqual(20 * np.log10(ganho), 0, delta=1.5)

    def test_continua_reduzindo_da_segunda_gravacao_em_diante(self):
        # FFmpeg até 9.0.2: só a primeira instância do processo reduzia (ver gravatela/ruido.py).
        pcm = estereo(voz(3) + chiado(3))
        for _ in range(8):
            saida = passar(RedutorRuido(), pcm)[:, 0].astype(float)
            self.assertLess(saida[na_pausa(len(saida))].std(), 600 / 5)

    def test_nao_desloca_a_voz(self):
        v = voz(4)
        saida = passar(RedutorRuido(), estereo(v))[:, 0].astype(float)
        self.assertLess(abs(deslocamento(v[:len(saida)], saida)), 48)  # menos de 1 ms

    def test_blocos_de_qualquer_tamanho_nao_perdem_amostra(self):
        v = voz(2)
        for bloco in (37, 441, 480, 7000):
            r = RedutorRuido()
            saida = passar(r, estereo(v), bloco)
            self.assertEqual(len(saida) + r.pendentes, len(v))
            self.assertLess(r.pendentes, 960)
            self.assertLess(abs(deslocamento(v[:len(saida)], saida[:, 0].astype(float))), 48)

    def test_silencio_digital_e_som_no_maximo(self):
        self.assertFalse(passar(RedutorRuido(), np.zeros((TAXA, 2), np.int16)).any())
        alto = passar(RedutorRuido(), estereo(np.sign(voz(1)) * 32767))
        self.assertEqual(alto.dtype, np.int16)

    def test_modelo_em_pasta_com_acento_e_espaco(self):
        # O .exe extrai o modelo em %TEMP%, que leva o nome do usuário do Windows.
        pasta = Path(tempfile.mkdtemp(prefix="gravatela João & é "))
        try:
            copia = shutil.copy(ruido.MODELO, pasta / "rnnoise.rnnn")
            with mock.patch.object(ruido, "MODELO", Path(copia)):
                self.assertEqual(len(RedutorRuido().processar(np.zeros((960, 2), np.int16))), 480)
            with mock.patch.object(ruido, "MODELO", pasta / "nao_existe.rnnn"):
                with self.assertRaises(FileNotFoundError):
                    RedutorRuido()
        finally:
            shutil.rmtree(pasta, ignore_errors=True)


class TesteMixerComReducao(unittest.TestCase):
    def test_so_o_microfone_e_filtrado_e_fica_no_lugar(self):
        v = voz(4)
        mic = np.clip(v + chiado(4), -32768, 32767).astype(np.int16)
        for reduzir in (True, False):
            m = Mixer([(TAXA, 2), (TAXA, 1, reduzir)])
            for i in range(0, len(mic), 960):
                m.adicionar(1, (i + 960) / TAXA, mic[i:i + 960].tobytes())
            saida = m.retirar(round(3.9 * TAXA))[:, 0].astype(float)
            self.assertLess(abs(deslocamento(v[:len(saida)], saida)), 48)
            chiado_na_pausa = saida[na_pausa(len(saida))].std()
            (self.assertLess if reduzir else self.assertGreater)(chiado_na_pausa, 300)
        m = Mixer([(TAXA, 2), (TAXA, 1, True)])
        pc = estereo(chiado(1))
        m.adicionar(0, 1.0, pc.tobytes())
        self.assertTrue((m.retirar(TAXA) == pc).all())  # o áudio do PC sai como entrou


if __name__ == "__main__":
    unittest.main()
