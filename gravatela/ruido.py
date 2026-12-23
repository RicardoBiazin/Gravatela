"""Redução de ruído do microfone: RNNoise, pelo filtro arnndn do FFmpeg que já vem no PyAV.

Rede neural treinada para separar voz de ruído (ventoinha, teclado, chiado). Tudo o que
não é voz é cortado, inclusive música e instrumentos: por isso dá para desligar.

Exige PyAV 19.1 ou mais novo (FFmpeg 9.1). Até o FFmpeg 9.0.2 o arnndn lê memória não
inicializada e, da segunda gravação em diante, deixava passar o ruído inteiro, sem erro nenhum
(corrigido em https://github.com/FFmpeg/FFmpeg/commit/5474b1e05a).
"""

from fractions import Fraction
from pathlib import Path

import av
import av.filter
import numpy as np

MODELO = Path(__file__).resolve().parent.parent / "recursos" / "rnnoise.rnnn"
TAXA = 48000  # o RNNoise só trabalha nesta taxa
BLOCO = 480  # e em blocos de 10 ms
ATRASO = 480  # a saída sai um bloco atrasada (sobreposição das janelas)


class RedutorRuido:
    """PCM s16 estéreo de 48 kHz entra e sai em `processar`; o atraso já vem descontado.

    O fim da gravação nunca é empurrado para fora do filtro (perdem-se até 20 ms): dar flush
    no arnndn com um bloco incompleto lê fora do buffer e derruba o processo (visto no FFmpeg 9.1).
    """

    def __init__(self):
        if not MODELO.is_file():
            raise FileNotFoundError(f"modelo de redução de ruído ausente: {MODELO}")
        self._grafo = av.filter.Graph()
        self._grafo.threads = 1
        self._entrada = self._grafo.add_abuffer(sample_rate=TAXA, format="fltp", layout="stereo",
                                                time_base=Fraction(1, TAXA))
        filtro = self._grafo.add("arnndn", model=str(MODELO))
        self._saida = self._grafo.add("abuffersink")
        self._entrada.link_to(filtro)
        filtro.link_to(self._saida)
        self._grafo.configure()
        self._resto = np.zeros((0, 2), np.int16)
        self._enviadas = 0
        self._descartar = ATRASO
        self.pendentes = 0  # amostras que entraram e ainda não saíram

    def processar(self, pcm: np.ndarray) -> np.ndarray:
        """(n, 2) int16 -> (m, 2) int16, continuação exata do que já saiu; m pode ser 0."""
        self.pendentes += len(pcm)
        pcm = np.concatenate([self._resto, pcm])
        inteiro = len(pcm) - len(pcm) % BLOCO
        self._resto = pcm[inteiro:]
        partes = [np.zeros((0, 2), np.float32)]
        if inteiro:
            planar = np.ascontiguousarray(pcm[:inteiro].T, dtype=np.float32) / 32768
            quadro = av.AudioFrame.from_ndarray(planar, format="fltp", layout="stereo")
            quadro.sample_rate = TAXA
            quadro.pts = self._enviadas
            quadro.time_base = Fraction(1, TAXA)
            self._enviadas += inteiro
            self._entrada.push(quadro)
            while True:
                try:
                    partes.append(self._saida.pull().to_ndarray().T)
                except av.BlockingIOError:  # o filtro quer mais entrada
                    break
        saida = np.concatenate(partes)
        corte = min(self._descartar, len(saida))
        self._descartar -= corte
        saida = saida[corte:]
        self.pendentes -= len(saida)
        return np.clip(np.rint(saida * 32768), -32768, 32767).astype(np.int16)
