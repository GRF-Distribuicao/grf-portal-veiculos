import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAMPOS_FIXOS,
  codigoDaLista,
  divergencias,
  juntarComplemento,
  montarCadastro,
} from '../supabase/functions/sankhya-veiculos/cadastro.ts';

// Dados fictícios (o repositório é público).
const portal = () => ({
  plate: 'abc-1d23',
  brand_model: 'Fiat/Fiorino Flex',
  renavam: '00123456789',
  chassis: '9bd 0000000000001',
  manufacture_year: null,
  model_year: null,
  sankhya_tipo_rodado: null,
  sankhya_tipo_carroceria: '02-Fechada/Baú',
  sankhya_codparc: 145984,
  tare_kg: '1131',
  lotacao_kg: '500.00',
  rntrc: '060.000.001',
  color: 'branca',
  engine_number: null,
  sankhya_codcid: null,
  sankhya_combustivel: null,
});

test('código da lista do Sankhya', () => {
  assert.equal(codigoDaLista('03-Cavalo Mecânico'), '03');
  assert.equal(codigoDaLista('00-Não Aplicável'), '00');
  assert.equal(codigoDaLista('Cavalo'), null);
  assert.equal(codigoDaLista(null), null);
});

test('complemento só preenche o que o portal tem vazio e não muda o portal', () => {
  const p = portal();
  const antes = JSON.stringify(p);
  const { dados, doComplemento } = juntarComplemento(p, {
    tipo_rodado: '05-Utilitário',
    tipo_carroceria: '01-Aberta', // portal já tem 02: vale o portal
    ano_fabricacao: 2023,
    ano_modelo: 2024,
    codcid: null,
    combustivel: null,
  });
  assert.equal(JSON.stringify(p), antes);
  assert.equal(dados.sankhya_tipo_rodado, '05-Utilitário');
  assert.equal(dados.sankhya_tipo_carroceria, '02-Fechada/Baú');
  assert.deepEqual(doComplemento.sort(), ['manufacture_year', 'model_year', 'sankhya_tipo_rodado']);
});

test('monta o registro com o mapa combinado', () => {
  const { dados } = juntarComplemento(portal(), {
    tipo_rodado: '05-Utilitário', tipo_carroceria: null, ano_fabricacao: 2023, ano_modelo: 2024,
    codcid: 1645, combustivel: 'd',
  });
  const { campos, faltando, avisos } = montarCadastro(dados);
  assert.deepEqual(faltando, []);
  assert.deepEqual(avisos, []);
  assert.deepEqual(campos, {
    PLACA: 'ABC1D23',
    MARCAMODELO: 'FIAT/FIORINO FLEX',
    RENAVAM: '00123456789',
    CHASSIS: '9BD0000000000001',
    ANOFABRIC: '2023',
    ANOMOD: '2024',
    TIPOROD: '05',
    TIPOCAR: '02',
    CODPARC: '145984',
    PESOMAX: '500',
    TARA: '1131',
    ANTT: '060000001',
    COR: 'BRANCA',
    CODCID: '1645',
    COMBUSTIVEL: 'D',
    ...CAMPOS_FIXOS,
  });
  for (const k of ['PROPRIO', 'TIPOPROP', 'CATEGORIA', 'CODVEICULO']) {
    assert.equal(k in campos, false, k);
  }
});

test('faltando dados obrigatórios: não envia', () => {
  const p = { ...portal(), renavam: 'abc', lotacao_kg: null, tare_kg: '0', sankhya_codparc: null };
  const { faltando } = montarCadastro(p);
  for (const f of ['Renavam', 'Lotação', 'Tara', 'Parceiro (código da transportadora)', 'Tipo de rodado', 'Ano de fabricação', 'Ano do modelo', 'Cidade do veículo', 'Combustível']) {
    assert.ok(faltando.includes(f), f);
  }
});

test('ano do modelo menor que o de fabricação: não envia', () => {
  const p = { ...portal(), manufacture_year: 2020, model_year: 2019, sankhya_tipo_rodado: '05-Utilitário' };
  assert.ok(montarCadastro(p).faltando.includes('Ano do modelo menor que o de fabricação'));
});

test('sem RNTRC: envia sem ANTT e avisa', () => {
  const p = { ...portal(), rntrc: null, manufacture_year: 2020, model_year: 2020, sankhya_tipo_rodado: '05-Utilitário', sankhya_codcid: 1645, sankhya_combustivel: 'D' };
  const r = montarCadastro(p);
  assert.deepEqual(r.faltando, []);
  assert.equal('ANTT' in r.campos, false);
  assert.equal(r.avisos.length, 1);
});

test('conferência depois do envio', () => {
  const enviados = { PLACA: 'ABC1D23', PESOMAX: '500', RENAVAM: '00123456789', COR: 'BRANCA', TARA: '1131' };
  const gravados = { PLACA: 'ABC1D23', PESOMAX: '500.0', RENAVAM: '00123456789', COR: 'branca', TARA: null };
  assert.deepEqual(divergencias(enviados, gravados), [{ campo: 'TARA', enviado: '1131', gravado: null }]);
});
