import test from 'node:test';
import assert from 'node:assert/strict';
import { missingSankhyaFields, sankhyaFilterOf } from '../src/lib/grf-sankhya-queue.ts';

const completo = {
  plate: 'RFJ4E09', brand_model: 'FIAT', sankhya_codparc: 145984, sankhya_tipo_rodado: '05-Utilitário',
  sankhya_tipo_carroceria: '02-Fechada/Baú', renavam: '123', chassis: '9BD', manufacture_year: 2020,
  model_year: 2021, tare_kg: 1000, lotacao_kg: 650, sankhya_codcid: 1645, sankhya_combustivel: 'D',
};

test('veículo com todos os campos pode receber o OK', () => {
  assert.deepEqual(missingSankhyaFields(completo), []);
  assert.equal(sankhyaFilterOf([], null), 'PRONTOS');
});

test('lista o que falta (rodado, carroceria, parceiro, números zerados)', () => {
  const faltando = { ...completo, sankhya_tipo_rodado: null, sankhya_tipo_carroceria: ' ', sankhya_codparc: null, tare_kg: 0 };
  assert.deepEqual(missingSankhyaFields(faltando), [
    'Parceiro (código da transportadora)', 'Tipo de rodado', 'Tipo de carroceria', 'Tara',
  ]);
  assert.equal(sankhyaFilterOf(['Tipo de rodado'], null), 'FALTAM_DADOS');
});

test('com OK dado o veículo sai dos outros filtros', () => {
  assert.equal(sankhyaFilterOf([], 'AGUARDANDO_ENVIO'), 'COM_OK');
  assert.equal(sankhyaFilterOf(['Tara'], 'ERRO'), 'COM_OK');
});

test('complemento do Sankhya só preenche o que o portal deixou vazio', async () => {
  const { withSankhyaComplement, completableMissing } = await import('../src/lib/grf-sankhya-queue.ts');
  const portal = { ...completo, sankhya_tipo_rodado: null, manufacture_year: null, model_year: 2021 };
  const comp = { tipo_rodado: '03-Cavalo Mecânico', tipo_carroceria: '05-Sider', ano_fabricacao: 2019, ano_modelo: 1999, codcid: null, combustivel: null };
  const { fields, fromComplement } = withSankhyaComplement(portal, comp);
  assert.equal(fields.sankhya_tipo_rodado, '03-Cavalo Mecânico');
  assert.equal(fields.manufacture_year, 2019);
  // O portal prevalece: carroceria e ano do modelo já existiam e não mudam.
  assert.equal(fields.sankhya_tipo_carroceria, '02-Fechada/Baú');
  assert.equal(fields.model_year, 2021);
  assert.deepEqual(fromComplement, ['sankhya_tipo_rodado', 'manufacture_year']);
  assert.deepEqual(portal.sankhya_tipo_rodado, null, 'o objeto do portal não é alterado');
  assert.deepEqual(missingSankhyaFields(fields), []);
  assert.deepEqual(completableMissing({ ...completo, sankhya_tipo_rodado: null, model_year: null }), ['tipo_rodado', 'ano_modelo']);
  assert.deepEqual(withSankhyaComplement(portal, null).fromComplement, []);
});

test('cidade e combustível vêm do complemento e são obrigatórios', async () => {
  const { withSankhyaComplement, completableMissing } = await import('../src/lib/grf-sankhya-queue.ts');
  const portal = { ...completo, sankhya_codcid: null, sankhya_combustivel: null };
  assert.deepEqual(missingSankhyaFields(portal), ['Cidade do veículo', 'Combustível']);
  assert.deepEqual(completableMissing(portal), ['codcid', 'combustivel']);
  const comp = { tipo_rodado: null, tipo_carroceria: null, ano_fabricacao: null, ano_modelo: null, codcid: 4211, combustivel: 'D' };
  const { fields, fromComplement } = withSankhyaComplement(portal, comp);
  assert.equal(fields.sankhya_codcid, 4211);
  assert.equal(fields.sankhya_combustivel, 'D');
  assert.deepEqual(fromComplement, ['sankhya_codcid', 'sankhya_combustivel']);
  assert.deepEqual(missingSankhyaFields(fields), []);
});
