import fcntl
import os
import pty
import select
import struct
import subprocess
import sys
import termios

master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 35, 120, 0, 0))
child = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave)
os.close(slave)
while child.poll() is None:
    readable, _, _ = select.select([master], [], [], 0.1)
    if not readable:
        continue
    try:
        output = os.read(master, 65536)
    except OSError:
        break
    if not output:
        break
    os.write(sys.stdout.fileno(), output)
os.close(master)
sys.exit(child.wait())
