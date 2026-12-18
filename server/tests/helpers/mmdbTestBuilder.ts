import { normalizeIpAddress } from '../../src/utils/crypto.js';

interface TrieNode {
  left: TrieNode | number | null;
  right: TrieNode | number | null;
}

export interface MmdbTestEntry {
  cidr: string;
  record: Record<string, unknown>;
}

const METADATA_START_MARKER = Buffer.from('ABCDEF4D61784D696E642E636F6D', 'hex');

function parseCidrBits(cidr: string): number[] {
  const slashIdx = cidr.indexOf('/');
  const rawIp = slashIdx === -1 ? cidr : cidr.slice(0, slashIdx);
  const normalized = normalizeIpAddress(rawIp);
  if (normalized === 'unknown') {
    throw new Error(`Invalid test CIDR IP: ${cidr}`);
  }

  const isIpv4 = !normalized.includes(':');
  const prefix =
    slashIdx === -1
      ? isIpv4
        ? 32
        : 128
      : Number.parseInt(cidr.slice(slashIdx + 1), 10);

  let fullBits: number[];
  if (isIpv4) {
    const octets = normalized.split('.').map((part) => Number.parseInt(part, 10));
    // MaxMind IPv6 trees map IPv4 addresses at 96 zero bits + 32 IPv4 bits.
    fullBits = Array<number>(96).fill(0);
    for (const octet of octets) {
      for (let b = 7; b >= 0; b -= 1) {
        fullBits.push((octet >> b) & 1);
      }
    }
    return fullBits.slice(0, 96 + prefix);
  }

  const [leftSide, rightSide] = normalized.includes('::')
    ? normalized.split('::')
    : [normalized, undefined];
  const leftParts = leftSide ? leftSide.split(':').filter(Boolean) : [];
  const rightParts = rightSide ? rightSide.split(':').filter(Boolean) : [];
  const missing =
    rightSide !== undefined ? 8 - (leftParts.length + rightParts.length) : 0;
  const hextets = [
    ...leftParts.map((h) => Number.parseInt(h, 16)),
    ...Array<number>(Math.max(0, missing)).fill(0),
    ...rightParts.map((h) => Number.parseInt(h, 16)),
  ];

  fullBits = [];
  for (const hex of hextets) {
    for (let b = 15; b >= 0; b -= 1) {
      fullBits.push((hex >> b) & 1);
    }
  }
  return fullBits.slice(0, prefix);
}

function encodeCtrlHeader(typeNum: number, size: number): Buffer {
  if (typeNum <= 7) {
    if (size < 29) {
      return Buffer.from([(typeNum << 5) | size]);
    }
    if (size < 285) {
      return Buffer.from([(typeNum << 5) | 29, size - 29]);
    }
    const val = size - 285;
    return Buffer.from([(typeNum << 5) | 30, (val >> 8) & 0xff, val & 0xff]);
  }
  const extendedType = typeNum - 7;
  if (size < 29) {
    return Buffer.from([size, extendedType]);
  }
  const val = size - 29;
  return Buffer.from([29, extendedType, val]);
}

function encodeMmdbValue(value: unknown): Buffer {
  if (typeof value === 'boolean') {
    // Boolean: extended type 14 -> (0 << 5) | (value ? 1 : 0), followed by 14 - 7 = 7
    return Buffer.from([value ? 1 : 0, 7]);
  }
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    // Use Uint32 (type 6) for integers >= 0; uint16 (type 5) works identically for metadata too.
    if (value === 0) {
      return encodeCtrlHeader(6, 0);
    }
    const bytes: number[] = [];
    let tmp = value;
    while (tmp > 0) {
      bytes.unshift(tmp & 0xff);
      tmp = Math.floor(tmp / 256);
    }
    return Buffer.concat([encodeCtrlHeader(6, bytes.length), Buffer.from(bytes)]);
  }
  if (typeof value === 'string') {
    const strBuf = Buffer.from(value, 'utf8');
    return Buffer.concat([encodeCtrlHeader(2, strBuf.length), strBuf]);
  }
  if (Array.isArray(value)) {
    const encodedItems = value.map((item) => encodeMmdbValue(item));
    return Buffer.concat([encodeCtrlHeader(11, value.length), ...encodedItems]);
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    const parts: Buffer[] = [encodeCtrlHeader(7, entries.length)];
    for (const [k, v] of entries) {
      parts.push(encodeMmdbValue(k), encodeMmdbValue(v));
    }
    return Buffer.concat(parts);
  }
  throw new Error(`Unsupported MMDB test value type: ${typeof value}`);
}

export function buildTestMmdbBuffer(options: {
  databaseType: string;
  entries: MmdbTestEntry[];
}): Buffer {
  const root: TrieNode = { left: null, right: null };
  const dataChunks: Buffer[] = [];
  let dataSectionLen = 0;

  for (const entry of options.entries) {
    const recordBuf = encodeMmdbValue(entry.record);
    const dataOffset = dataSectionLen;
    dataChunks.push(recordBuf);
    dataSectionLen += recordBuf.length;

    const bits = parseCidrBits(entry.cidr);
    let node = root;
    for (let i = 0; i < bits.length - 1; i += 1) {
      const bit = bits[i]!;
      if (bit === 0) {
        if (!node.left || typeof node.left === 'number') {
          node.left = { left: null, right: null };
        }
        node = node.left;
      } else {
        if (!node.right || typeof node.right === 'number') {
          node.right = { left: null, right: null };
        }
        node = node.right;
      }
    }

    const lastBit = bits[bits.length - 1]!;
    if (lastBit === 0) {
      node.left = dataOffset;
    } else {
      node.right = dataOffset;
    }
  }

  // Assign indices to all internal trie nodes in BFS order
  const nodes: TrieNode[] = [root];
  const nodeIndex = new Map<TrieNode, number>([[root, 0]]);
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i]!;
    if (n.left && typeof n.left !== 'number' && !nodeIndex.has(n.left)) {
      nodeIndex.set(n.left, nodes.length);
      nodes.push(n.left);
    }
    if (n.right && typeof n.right !== 'number' && !nodeIndex.has(n.right)) {
      nodeIndex.set(n.right, nodes.length);
      nodes.push(n.right);
    }
  }

  const nodeCount = nodes.length;
  const searchTreeBuf = Buffer.alloc(nodeCount * 6);
  const separatorBuf = Buffer.alloc(16, 0);

  const encodePointer = (child: TrieNode | number | null): number => {
    if (child === null) {
      return nodeCount; // Not found
    }
    if (typeof child === 'number') {
      return nodeCount + 16 + child;
    }
    return nodeIndex.get(child)!;
  };

  for (let i = 0; i < nodeCount; i += 1) {
    const n = nodes[i]!;
    const leftVal = encodePointer(n.left);
    const rightVal = encodePointer(n.right);
    const off = i * 6;
    searchTreeBuf[off] = (leftVal >> 16) & 0xff;
    searchTreeBuf[off + 1] = (leftVal >> 8) & 0xff;
    searchTreeBuf[off + 2] = leftVal & 0xff;
    searchTreeBuf[off + 3] = (rightVal >> 16) & 0xff;
    searchTreeBuf[off + 4] = (rightVal >> 8) & 0xff;
    searchTreeBuf[off + 5] = rightVal & 0xff;
  }

  const metadata = encodeMmdbValue({
    binary_format_major_version: 2,
    binary_format_minor_version: 0,
    build_epoch: Math.floor(Date.now() / 1000),
    database_type: options.databaseType,
    description: { en: 'Ayodhya Mahotsav Test MMDB' },
    ip_version: 6,
    languages: ['en'],
    node_count: nodeCount,
    record_size: 24,
  });

  return Buffer.concat([
    searchTreeBuf,
    separatorBuf,
    ...dataChunks,
    METADATA_START_MARKER,
    metadata,
  ]);
}
