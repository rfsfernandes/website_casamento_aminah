-- Plano de mesas ("Mesas e lugares"): um só plano, guardado como JSON (src/lib/mesas.ts).
-- Tem a forma da sala, as mesas e outros elementos, e quem se senta onde. Não guarda nomes:
-- cada lugar aponta para uma pessoa de uma resposta (r:<id da resposta>:<ordem da pessoa>).
CREATE TABLE IF NOT EXISTS mesas (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  plano         TEXT    NOT NULL,
  atualizado_em TEXT    NOT NULL
);
