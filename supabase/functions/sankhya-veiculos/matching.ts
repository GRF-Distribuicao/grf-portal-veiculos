// Cruzamento das placas do portal com a leitura do Sankhya, sem acesso a rede
// ou banco (testado em tests/sankhya-sync-matching.test.mjs).

export interface SankhyaVehicle {
  codveiculo: number;
  plate: string;
  codparc: number | null;
  ativo: string;
}

export interface PortalVehicle {
  id: string;
  plate: string;
  sankhyaRegistered: boolean;
  codparc: number | null; // parceiro da transportadora vinculada no portal
}

export interface MatchResult {
  /** Sem marca no portal e ativos no Sankhya: o modo "aplicar" marca true. */
  toMark: { vehicleId: string; plate: string; codveiculo: number; codparcSankhya: number | null; otherPartner: boolean }[];
  /** Sem marca no portal e só inativos no Sankhya: não marca. */
  inactive: { vehicleId: string; plate: string; codveiculo: number }[];
  /** Sem marca no portal e ausentes do Sankhya. */
  notFound: { vehicleId: string; plate: string }[];
  /** Marcados no portal, mas a placa não aparece no Sankhya (só aviso). */
  markedButMissing: { vehicleId: string; plate: string }[];
}

export function plateKey(value: string | null | undefined): string {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function isActive(ativo: string): boolean {
  return String(ativo ?? "").trim().toUpperCase() === "S";
}

export function matchVehicles(portal: PortalVehicle[], sankhya: SankhyaVehicle[]): MatchResult {
  const byPlate = new Map<string, SankhyaVehicle[]>();
  for (const s of sankhya) {
    const key = plateKey(s.plate);
    if (!key) continue;
    const list = byPlate.get(key) ?? [];
    list.push(s);
    byPlate.set(key, list);
  }

  const result: MatchResult = { toMark: [], inactive: [], notFound: [], markedButMissing: [] };
  for (const v of portal) {
    const key = plateKey(v.plate);
    const found = key ? byPlate.get(key) ?? [] : [];
    if (v.sankhyaRegistered) {
      if (!found.length) result.markedButMissing.push({ vehicleId: v.id, plate: v.plate });
      continue;
    }
    if (!found.length) {
      result.notFound.push({ vehicleId: v.id, plate: v.plate });
      continue;
    }
    const active = found.filter((s) => isActive(s.ativo));
    if (!active.length) {
      result.inactive.push({ vehicleId: v.id, plate: v.plate, codveiculo: found[0].codveiculo });
      continue;
    }
    // Mais de um cadastro ativo da mesma placa: prefere o do mesmo parceiro.
    const best = active.find((s) => v.codparc != null && s.codparc === v.codparc) ?? active[0];
    result.toMark.push({
      vehicleId: v.id,
      plate: v.plate,
      codveiculo: best.codveiculo,
      codparcSankhya: best.codparc,
      otherPartner: v.codparc != null && best.codparc !== v.codparc,
    });
  }
  return result;
}
