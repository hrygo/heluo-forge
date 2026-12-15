/** Identify the platform and architecture of the 64-bit executables we distribute. */
export function cliLauncherTarget(bytes) {
  return binaryTarget(bytes, false);
}

/** A loadable Node addon uses MH_BUNDLE, ET_DYN or the PE DLL flag. */
export function nativeAddonTarget(bytes) {
  return binaryTarget(bytes, true);
}

function binaryTarget(bytes, addon) {
  if (bytes.length >= 32 && bytes.readUInt32LE(0) === 0xfeedfacf) { // mach_header_64
    const cpuType = bytes.readUInt32LE(4);
    const fileType = bytes.readUInt32LE(12);
    return cpuType === 0x0100000c && fileType === (addon ? 8 : 2) ? 'darwin-arm64' : null; // ARM64, MH_BUNDLE or MH_EXECUTE
  }

  if (bytes.length >= 64 && bytes.readUInt32BE(0) === 0x7f454c46) { // ELF
    if (bytes[4] !== 2 || bytes[5] !== 1 || bytes[6] !== 1) return null; // ELF64, little endian, current version
    if (addon && bytes.readUInt16LE(16) !== 3) return null;
    const machine = bytes.readUInt16LE(18);
    if (machine === 62) return 'linux-x64'; // EM_X86_64
    if (machine === 183) return 'linux-arm64'; // EM_AARCH64
    return null;
  }

  if (bytes.length >= 64 && bytes.readUInt16LE(0) === 0x5a4d) { // DOS MZ header
    const peOffset = bytes.readUInt32LE(0x3c);
    if (peOffset < 64 || peOffset + 26 > bytes.length || bytes.readUInt32LE(peOffset) !== 0x00004550) return null;
    if (addon && !(bytes.readUInt16LE(peOffset + 22) & 0x2000)) return null;
    const machine = bytes.readUInt16LE(peOffset + 4);
    const optionalHeaderSize = bytes.readUInt16LE(peOffset + 20);
    if (optionalHeaderSize < 2 || peOffset + 24 + optionalHeaderSize > bytes.length) return null;
    return machine === 0x8664 && bytes.readUInt16LE(peOffset + 24) === 0x020b ? 'win32-x64' : null; // AMD64, PE32+
  }

  return null;
}
