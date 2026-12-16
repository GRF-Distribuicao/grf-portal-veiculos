import test from 'node:test';
import assert from 'node:assert/strict';
import { missingSankhyaFields, sankhyaFilterOf } from '../src/lib/grf-sankhya-queue.ts';

const completo = {
  plate: 'RFJ4E09', brand_model: 'FIAT', sankhya_codparc: 145984, sankhya_tipo_rodado: '05-Utilitário',
  sankhya_tipo_carroceria: '02-Fechada/Baú', renavam: '123', chassis: '9BD', manufacture_year: 2020,
  model_year: 2021, tare_kg: 1000, lotacao_kg: 650,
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
