(function (global) {
  'use strict';

  const RECORD_TYPES = new Set(['00', '01', '02', '03', '06']);
  const SHIFT_KEY = [8, 7, 6, 5, 4, 3, 2, 1];
  const FIELD_SEPARATOR = 0x1c;

  function decodeLatin1(bytes) {
    let output = '';
    const chunkSize = 8192;
    for (let start = 0; start < bytes.length; start += chunkSize) {
      const chunk = bytes.subarray(start, Math.min(start + chunkSize, bytes.length));
      output += String.fromCharCode.apply(null, chunk);
    }
    return output;
  }

  function decodeLine(bytes, phase) {
    const output = new Uint8Array(bytes.length);
    let keyIndex = phase;

    for (let i = 0; i < bytes.length; i += 1) {
      const value = bytes[i];
      if (value === FIELD_SEPARATOR) {
        output[i] = value;
        continue;
      }
      output[i] = (value - SHIFT_KEY[keyIndex % SHIFT_KEY.length] + 256) % 256;
      keyIndex += 1;
    }

    return decodeLatin1(output);
  }

  function splitBinaryLines(buffer) {
    const bytes = new Uint8Array(buffer);
    const lines = [];
    let start = 0;

    for (let i = 0; i < bytes.length; i += 1) {
      if (bytes[i] !== 10 && bytes[i] !== 13) continue;
      if (i > start) lines.push(bytes.slice(start, i));
      while (i + 1 < bytes.length && (bytes[i + 1] === 10 || bytes[i + 1] === 13)) i += 1;
      start = i + 1;
    }
    if (start < bytes.length) lines.push(bytes.slice(start));
    return lines;
  }

  function decodeRecord(line, lineNumber) {
    const matches = [];
    for (let phase = 0; phase < 8; phase += 1) {
      const decoded = decodeLine(line, phase);
      const recordType = decoded.split(String.fromCharCode(FIELD_SEPARATOR), 1)[0];
      if (RECORD_TYPES.has(recordType)) matches.push({ phase, decoded, recordType });
    }

    if (matches.length !== 1) {
      throw new Error(`Linha ${lineNumber}: não foi possível identificar unicamente o tipo do registro.`);
    }

    const result = matches[0];
    return {
      lineNumber,
      phase: result.phase,
      fields: result.decoded.split(String.fromCharCode(FIELD_SEPARATOR)),
    };
  }

  function parseDecimal(value) {
    if (value === null || value === undefined || value === '' || value === '.') return null;
    const normalized = String(value).trim().replace(/\./g, '').replace(',', '.');
    const number = Number(normalized);
    return Number.isFinite(number) ? number : null;
  }

  function parseCoordinate(raw) {
    if (!raw || raw === '.') return null;
    const match = String(raw).trim().match(/^(\d{1,2}[A-Z])\s+([\d.,-]+),([\d-]+),([\d.,-]+),([\d-]+),([\d.,-]+)$/i);
    if (!match) return { raw };
    const [, zone, eastInt, eastDecimals, northInt, northDecimals, z] = match;
    const easting = Number(`${eastInt.replace(/\./g, '')}.${eastDecimals}`);
    const northing = Number(`${northInt.replace(/\./g, '')}.${northDecimals}`);
    return {
      raw,
      zone: zone.toUpperCase(),
      easting: Number.isFinite(easting) ? easting : null,
      northing: Number.isFinite(northing) ? northing : null,
      altitude: parseDecimal(z),
    };
  }

  function parseMetadata(rows) {
    const metadata = {};
    const metadataRaw = [];
    for (const row of rows) {
      const value = row.fields[1] || '';
      metadataRaw.push(value);
      const separator = value.indexOf('=');
      if (separator === -1) continue;
      const key = value.slice(0, separator).trim();
      const itemValue = value.slice(separator + 1).trim();
      if (key) metadata[key] = itemValue;
    }
    return { metadata, metadataRaw };
  }

  function parseClassifications(metadata) {
    const codes = String(metadata.ListaCodigoClassificacoes || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    const descriptions = String(metadata.ListaClassificacoes || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

    return codes.map((code, index) => {
      const rawDescription = descriptions[index] || code;
      const dash = rawDescription.indexOf('-');
      return {
        code,
        symbol: dash >= 0 ? rawDescription.slice(0, dash).trim() : '',
        description: dash >= 0 ? rawDescription.slice(dash + 1).trim() : rawDescription,
      };
    });
  }

  function parseSpecies(metadata) {
    return String(metadata.ListaEspecies || '')
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item && item !== '*');
  }

  function createLoadId(metadata, fileName) {
    const key = metadata.Key || '';
    const date = metadata.Date || '';
    const base = `${key}|${date}|${fileName || ''}`;
    let hash = 2166136261;
    for (let i = 0; i < base.length; i += 1) {
      hash ^= base.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `opt-${(hash >>> 0).toString(16)}`;
  }

  function parseOptBuffer(buffer, fileName = 'carga.opt') {
    const lines = splitBinaryLines(buffer);
    if (!lines.length) throw new Error('O arquivo está vazio.');

    const signature = decodeLatin1(lines[0]).trim();
    if (signature !== 'P') throw new Error('Este arquivo não possui a assinatura esperada de uma carga Optimber.');

    const decodedRows = lines.slice(1).map((line, index) => decodeRecord(line, index + 2));
    const grouped = { '00': [], '01': [], '02': [], '03': [], '06': [] };
    for (const row of decodedRows) grouped[row.fields[0]].push(row);

    const { metadata, metadataRaw } = parseMetadata(grouped['00']);

    const properties = grouped['01'].map((row) => {
      const [, id, code, name, repeatedCode, activity] = row.fields;
      return { id, code, name, repeatedCode, activity };
    });

    const stands = grouped['02'].map((row) => {
      const [, id, name, cycle, areaOrRotation, measurementDate, extras, species, shape, flag] = row.fields;
      return {
        id,
        name,
        cycle,
        areaOrRotation,
        areaOrRotationNumber: parseDecimal(areaOrRotation),
        measurementDate,
        extras,
        species,
        shape,
        flag,
      };
    });

    const plots = grouped['03'].map((row) => {
      const [
        , standId, id, parcel, area, coordinateRaw, code1, code2,
        side1, side2, shape, type, slope1, slope2, status1, status2,
      ] = row.fields;
      return {
        id,
        standId,
        parcel,
        area,
        areaNumber: parseDecimal(area),
        coordinateRaw,
        coordinate: parseCoordinate(coordinateRaw),
        code1,
        code2,
        side1,
        side2,
        shape,
        type,
        slope1,
        slope2,
        status1,
        status2,
      };
    });

    const team = grouped['06'].map((row, index) => {
      const [, name, roleOrFlag, permissions] = row.fields;
      return { id: String(index + 1), name, roleOrFlag, permissions };
    });

    const standsById = Object.fromEntries(stands.map((stand) => [stand.id, stand]));
    const enrichedPlots = plots.map((plot) => ({
      ...plot,
      stand: standsById[plot.standId] || null,
    }));

    const requiredCounts = { metadata: 1, properties: 1, stands: 1, plots: 1 };
    for (const [key, minimum] of Object.entries(requiredCounts)) {
      const count = key === 'metadata' ? Object.keys(metadata).length : ({ properties, stands, plots })[key].length;
      if (count < minimum) throw new Error(`A carga não contém registros suficientes de ${key}.`);
    }

    return {
      version: 1,
      format: 'optimber-opt',
      id: createLoadId(metadata, fileName),
      fileName,
      importedAt: new Date().toISOString(),
      signature,
      metadata,
      metadataRaw,
      classifications: parseClassifications(metadata),
      species: parseSpecies(metadata),
      properties,
      stands,
      plots: enrichedPlots,
      team,
      summary: {
        decodedLines: decodedRows.length,
        metadata: Object.keys(metadata).length,
        properties: properties.length,
        stands: stands.length,
        plots: plots.length,
        team: team.length,
      },
    };
  }

  const api = { parseOptBuffer, parseDecimal, parseCoordinate };
  global.OptimberParser = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
