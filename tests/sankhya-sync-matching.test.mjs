import test from 'node:test';
import assert from 'node:assert/strict';
import { matchVehicles, plateKey } from '../supabase/functions/sankhya-veiculos/matching.ts';

const sankhya = [
  { codveiculo: 10, plate: 'RFJ-4E09', codparc: 145984, ativo: 'S' },
  { codveiculo: 11, plate: 'ABC1D23', codparc: 50858, ativo: 'N' },
  { codveiculo: 12, plate: 'XYZ9A87', codparc: 2, ativo: 'S' },
  { codveiculo: 13, plate: 'XYZ9A87', codparc: 126923, ativo: 'S' },
  { codveiculo: 14, plate: 'OUT0A00', codparc: 1, ativo: 'S' },
];

test('placa normaliza hífen e minúscula', () => {
  assert.equal(plateKey('rfj-4e09'), 'RFJ4E09');
});

test('ativa no Sankhya é marcada; inativa e ausente não; marcadas no portal só viram aviso', () => {
  const portal = [
    { id: 'a', plate: 'RFJ4E09', sankhyaRegistered: false, codparc: 145984 },
    { id: 'b', plate: 'ABC1D23', sankhyaRegistered: false, codparc: 50858 },
    { id: 'c', plate: 'NOV1A11', sankhyaRegistered: false, codparc: 50858 },
    { id: 'd', plate: 'MAR2B22', sankhyaRegistered: true, codparc: 1 },
    { id: 'e', plate: 'OUT0A00', sankhyaRegistered: true, codparc: 1 },
  ];
  const r = matchVehicles(portal, sankhya);
  assert.deepEqual(r.toMark.map((m) => [m.vehicleId, m.codveiculo, m.otherPartner]), [['a', 10, false]]);
  assert.deepEqual(r.inactive.map((m) => m.vehicleId), ['b']);
  assert.deepEqual(r.notFound.map((m) => m.vehicleId), ['c']);
  assert.deepEqual(r.markedButMissing.map((m) => m.vehicleId), ['d']);
});

test('placa duplicada no Sankhya prefere o parceiro da transportadora e avisa parceiro diferente', () => {
  const r1 = matchVehicles([{ id: 'x', plate: 'XYZ9A87', sankhyaRegistered: false, codparc: 126923 }], sankhya);
  assert.equal(r1.toMark[0].codveiculo, 13);
  assert.equal(r1.toMark[0].otherPartner, false);
  const r2 = matchVehicles([{ id: 'y', plate: 'XYZ9A87', sankhyaRegistered: false, codparc: 999 }], sankhya);
  assert.equal(r2.toMark[0].otherPartner, true);
});
