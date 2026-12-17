// UDP and TCP listeners. Real terminals answer on both, on the same port (4370).
import dgram from 'node:dgram';
import net from 'node:net';
import { parsePacket, buildPacket, wrapTcp, TcpFramer } from './packet.js';
import { cmdName } from './constants.js';

const UDP_IDLE_MS = 5 * 60 * 1000;

export async function startServer({ device, log, host = '0.0.0.0', port = 4370, udp = true, tcp = true }) {
  const closers = [];

  // Runs one incoming packet through the session and returns the reply packets.
  function exchange(session, raw, transport, remote) {
    let pkt;
    try {
      pkt = parsePacket(raw);
    } catch (err) {
      log.warn(`${transport} ${remote}: ${err.message}`);
      return [];
    }
    const inFlag = session.sessionId && pkt.sessionId !== session.sessionId && pkt.command !== 1000 ? 'session-mismatch' : undefined;
    let replies;
    try {
      replies = session.handle(pkt);
    } catch (err) {
      log.warn(`${transport} ${remote}: error handling ${cmdName(pkt.command)}: ${err.stack}`);
      replies = [{ command: 2001, data: Buffer.alloc(0), note: `server error: ${err.message}`, flag: 'server-error' }];
    }
    log.packet({
      dir: 'in', transport, remote, session: pkt.sessionId, cmd: pkt.command, name: cmdName(pkt.command),
      replyId: pkt.replyId, data: pkt.data, checksumOk: pkt.checksumOk, note: replies[0]?.note,
      flag: replies.find((r) => r.flag)?.flag ?? inFlag,
    });
    return replies.map((r) => {
      log.packet({
        dir: 'out', transport, remote, session: session.sessionId, cmd: r.command, name: cmdName(r.command),
        replyId: pkt.replyId, data: r.data,
      });
      return buildPacket(r.command, session.sessionId, pkt.replyId, r.data);
    });
  }

  if (udp) {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: false });
    const sessions = new Map(); // "ip:port" -> { session, timer }
    sock.on('message', (msg, rinfo) => {
      const remote = `${rinfo.address}:${rinfo.port}`;
      let entry = sessions.get(remote);
      if (!entry) {
        entry = { session: device.newSession('udp', remote) };
        sessions.set(remote, entry);
        log.info(`udp ${remote} new client`);
      }
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => sessions.delete(remote), UDP_IDLE_MS);
      for (const out of exchange(entry.session, msg, 'udp', remote)) sock.send(out, rinfo.port, rinfo.address);
      if (entry.session.closed) {
        clearTimeout(entry.timer);
        sessions.delete(remote);
      }
    });
    await new Promise((resolve, reject) => {
      sock.once('error', reject);
      sock.bind(port, host, () => {
        sock.off('error', reject);
        sock.on('error', (err) => log.warn(`udp error: ${err.message}`));
        resolve();
      });
    });
    closers.push(() => new Promise((r) => sock.close(r)));
  }

  let tcpServer;
  if (tcp) {
    tcpServer = net.createServer((conn) => {
      const remote = `${conn.remoteAddress?.replace(/^::ffff:/, '')}:${conn.remotePort}`;
      const session = device.newSession('tcp', remote);
      const framer = new TcpFramer();
      log.info(`tcp ${remote} connected`);
      conn.setNoDelay(true);
      conn.on('data', (chunk) => {
        const { packets, garbage } = framer.push(chunk);
        for (const g of garbage) log.warn(`tcp ${remote}: ${g.length} bytes without ZK header skipped: ${g.subarray(0, 64).toString('hex')}`);
        for (const raw of packets) {
          for (const out of exchange(session, raw, 'tcp', remote)) conn.write(wrapTcp(out));
          if (session.closed) {
            conn.end();
            return;
          }
        }
      });
      conn.on('error', (err) => log.info(`tcp ${remote} ${err.code ?? err.message}`));
      conn.on('close', () => log.info(`tcp ${remote} disconnected`));
    });
    await new Promise((resolve, reject) => {
      tcpServer.once('error', reject);
      tcpServer.listen(port, host, () => {
        tcpServer.off('error', reject);
        resolve();
      });
    });
    closers.push(() => new Promise((r) => tcpServer.close(r)));
  }

  return {
    port: tcpServer?.address()?.port ?? port,
    close: () => Promise.all(closers.map((c) => c())),
  };
}
