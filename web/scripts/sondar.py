"""Faixas e duração de um arquivo gravado, em JSON (usado pela fumaca.mjs)."""

import json
import sys

import av

with av.open(sys.argv[1]) as f:
    faixas = [{"codec_type": s.type, "codec_name": s.codec_context.name,
               "width": getattr(s.codec_context, "width", None),
               "height": getattr(s.codec_context, "height", None)} for s in f.streams]
    # O WebM do MediaRecorder não traz a duração: vale o fim do último pacote de qualquer faixa.
    fim = max(float((p.pts + (p.duration or 0)) * p.time_base) for p in f.demux() if p.pts is not None)
print(json.dumps({"duracao": fim, "streams": faixas}))
