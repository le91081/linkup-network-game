// 主機上的 ps：procps-ng 4.0.4（Ubuntu 24.04 的 procps 2:4.0.4-4ubuntu3），照 src/ps 的 parser.c、select.c、sortformat.c、display.c、output.c 寫的。
// 參數：先當 UNIX（SysV）的選項解析，失敗了整個重來一次當 BSD 的（ps -aux 就是這樣變成 ps aux）；兩次都失敗印「error: …」與用法，結束狀態 1。
// 選程式：select_bits 那張表（自己的、有沒有 tty、是不是 session leader、是不是這個 tty 上的）加上 -p -u -t -C… 的清單，r 只留在跑的，-N 反過來。
// 欄位：format_array 每一欄的寬度、靠左靠右、只有程式 / 只有執行緒才印（m、-m 的兩種列）；印的時候照 show_one_proc 算位置：
//   前一欄太長就往後推、最後一欄（COMMAND）用掉剩下的寬度；輸出不是終端機（接管線、存檔）就不切。
// 資料從 engine/proctab.js 的程式表來；看不到的（別人的程式的 wchan、exe、環境變數、namespace）跟真的一樣印 -。
import { strftime } from './term-date.js';
import { HZ } from '../engine/proctab.js';

const OUTBUF = 2 * 64 * 1024; // OUTBUF_SIZE：不是終端機的時候當作這麼寬
const PAGE_KB = 4;
const PID_LEN = 7; // procps_pid_length()：kernel.pid_max 是 4194304

// ───────────── format_array（spec 標題 pr sr 寬度+對齊[+PIDMAX]+印的時機 廠商） ─────────────
const FMT_TABLE = '%cpu %CPU pcpu UTILIZATION 4RET BSD;%mem %MEM pmem VM_RSS 4RPO BSD;_left LLLLLLLL t_left noop 8LET TST;_left2 L2L2L2L2 t_left2 noop 8LET TST;_right RRRRRRRRRRR t_right noop 11RET TST;_right2 R2R2R2R2R2R t_right2 noop 11RET TST;_unlimited U t_unlimited noop 16UET TST;_unlimited2 U2 t_unlimited2 noop 16UET TST;acflag ACFLG nop noop 5RAN XXX;acflg ACFLG nop noop 5RAN BSD;addr ADDR nop noop 4RAN XXX;addr_1 ADDR nop noop 1LAN LNX;ag_id AGID agid AUTOGRP_ID 5RAN LNX;ag_nice AGNI agnice AUTOGRP_NICE 4RAN LNX;alarm ALARM nop noop 5RAN LNX;argc ARGC nop noop 4RPO LNX;args COMMAND args CMDLINE 27UPO U98;atime TIME time TIME_ALL 8RET SOE;blocked BLOCKED sigmask SIGBLOCKED 9GTO BSD;bnd BND nop noop 1RTO AIX;bsdstart START bsdstart TICS_BEGAN 6RET LNX;bsdtime TIME bsdtime TICS_ALL 6RET LNX;c C c UTILIZATION 2RET SUN;caught CAUGHT sigcatch SIGCATCH 9GTO BSD;cgname CGNAME cgname CGNAME 27UPO LNX;cgroup CGROUP cgroup CGROUP 27UPO LNX;cgroupns CGROUPNS cgroupns NS_CGROUP 10RET LNX;class CLS class SCHED_CLASS 3LTO XXX;cls CLS class SCHED_CLASS 3RTO HPU;cmaj_flt - nop noop 1RAN LNX;cmd CMD args CMDLINE 27UPO DEC;cmin_flt - nop noop 1RAN LNX;cnswap - nop noop 1RAN LNX;comm COMMAND comm CMD 15UPO U98;command COMMAND args CMDLINE 27UPO XXX;context CONTEXT context ID_TGID 31LET LNX;cp CP cp UTILIZATION 3RET DEC;cpu CPU nop noop 3RAN BSD;cpuid CPUID psr PROCESSOR 5RTO BSD;cputime TIME time TIME_ALL 8RET DEC;cputimes TIME times TIME_ALL 8RET LNX;ctid CTID nop noop 5RET SUN;cuc %CUC utilization_c UTILIZATION_C 7RAN XXX;cursig CURSIG nop noop 6RAN DEC;cutime - nop TICS_USER_C 1RAN LNX;cuu %CUU utilization UTILIZATION 6RAN XXX;cwd CWD nop noop 3LAN LNX;drs DRS drs VSIZE_BYTES 5RPO LNX;dsiz DSIZ dsiz VSIZE_BYTES 4RPO LNX;egid EGID egid ID_EGID 5RET LNX;egroup EGROUP egroup ID_EGROUP 8SET LNX;eip EIP eip ADDR_CURR_EIP 16RTO LNX;emul EMUL nop noop 13LPO BSD;end_code E_CODE nop ADDR_CODE_END 16RPO LNx;environ ENVIRONMENT nop noop 11UPO LNx;esp ESP esp ADDR_CURR_ESP 16RTO LNX;etime ELAPSED etime TIME_ELAPSED 11RET U98;etimes ELAPSED etimes TIME_ELAPSED 7RET BSD;euid EUID euid ID_EUID 5RET LNX;euser EUSER euser ID_EUSER 8SET LNX;exe EXE exe EXE 27UPO LNX;f F flag FLAGS 1RET XXX;fgid FGID fgid FLAGS 5RET LNX;fgroup FGROUP fgroup ID_FGROUP 8SET LNX;flag F flag FLAGS 1RET DEC;flags F flag FLAGS 1RET BSD;fname COMMAND fname CMD 8LPO SUN;fsgid FSGID fgid ID_FGID 5RET LNX;fsgroup FSGROUP fgroup ID_FGROUP 8SET LNX;fsuid FSUID fuid ID_FUID 5RET LNX;fsuser FSUSER fuser ID_FUSER 8SET LNX;fuid FUID fuid ID_FUID 5RET LNX;fuser FUSER fuser ID_FUSER 8SET LNX;gid GID egid ID_EGID 5RET SUN;group GROUP egroup ID_EGROUP 8SET U98;ignored IGNORED sigignore SIGIGNORE 9GTO BSD;inblk INBLK nop noop 5RAN BSD;inblock INBLK nop noop 5RAN DEC;intpri PRI opri PRIORITY 3RTO HPU;ipcns IPCNS ipcns NS_IPC 10RET LNX;jid JID nop noop 1RPO SGI;jobc JOBC nop noop 4RAN XXX;ktrace KTRACE nop noop 8RAN BSD;ktracep KTRACEP nop noop 8RAN BSD;label LABEL context ID_TGID 31LET SGI;lastcpu C psr PROCESSOR 3RTO BSD;lim LIM lim RSS_RLIM 5RAN BSD;login LOGNAME nop noop 8LAN BSD;logname LOGNAME nop noop 8LAN XXX;longtname TTY tty8 TTY_NAME 8LPO DEC;lsession SESSION sd_session SD_SESS 11LET LNX;lstart STARTED lstart TICS_BEGAN 24RET XXX;luid LUID luid ID_LOGIN 5RET LNX;luser LUSER nop noop 8SET LNX;lwp LWP tasks ID_PID 5R+TO SUN;lxc LXC lxcname LXCNAME 8LET LNX;m_drs DRS drs VSIZE_BYTES 5RPO LNx;m_dt DT nop noop 4RPO LNx;m_lrs LRS nop noop 5RPO LNx;m_resident RES nop MEM_RES_PGS 5RPO LNx;m_share SHRD nop MEM_SHR_PGS 5RPO LNx;m_size SIZE size VSIZE_BYTES 5RPO LNX;m_swap SWAP nop noop 5RPO LNx;m_trs TRS trs VSIZE_BYTES 5RPO LNx;machine MACHINE sd_machine SD_MACH 31LET LNX;maj_flt MAJFL majflt FLT_MAJ 6RAN LNX;majflt MAJFLT majflt FLT_MAJ 6RAN XXX;min_flt MINFL minflt FLT_MIN 6RAN LNX;minflt MINFLT minflt FLT_MIN 6RAN XXX;mntns MNTNS mntns NS_MNT 10RET LNX;msgrcv MSGRCV nop noop 6RAN XXX;msgsnd MSGSND nop noop 6RAN XXX;mwchan MWCHAN nop noop 6WTO BSD;netns NETNS netns NS_NET 10RET LNX;ni NI nice NICE 3RTO BSD;nice NI nice NICE 3RTO U98;nivcsw IVCSW nop noop 5RAN XXX;nlwp NLWP nlwp NLWP 4RPO SUN;nsignals NSIGS nop noop 5RAN DEC;nsigs NSIGS nop noop 5RAN BSD;nswap NSWAP nop noop 5RAN XXX;numa NUMA numa PROCESSOR_NODE 4RAN XXX;nvcsw VCSW nop noop 5RAN XXX;nwchan WCHAN nop noop 6RTO XXX;oom OOM oom OOM_SCORE 4RTO XXX;oomadj OOMADJ oom_adj OOM_ADJ 5RTO XXX;opri PRI opri PRIORITY 3RTO SUN;osz SZ nop noop 2RPO SUN;oublk OUBLK nop noop 5RAN BSD;oublock OUBLK nop noop 5RAN DEC;ouid OWNER sd_ouid SD_OUID 5LET LNX;p_ru P_RU nop noop 6RAN BSD;paddr PADDR nop noop 6RAN BSD;pagein PAGEIN majflt FLT_MAJ 6RAN XXX;pcpu %CPU pcpu UTILIZATION 4RET U98;pending PENDING sig SIGNALS 9GET BSD;pgid PGID pgid ID_PGRP 5R+PO U98;pgrp PGRP pgid ID_PGRP 5R+PO LNX;pid PID procs ID_TGID 5R+PO U98;pidns PIDNS pidns NS_PID 10RET LNX;pmem %MEM pmem VM_RSS 4RPO XXX;poip - nop noop 1RAN BSD;policy POL class SCHED_CLASS 3LTO DEC;ppid PPID ppid ID_PPID 5R+PO U98;pri PRI pri PRIORITY 3RTO XXX;pri_api API pri_api PRIORITY 3RTO LNX;pri_bar BAR pri_bar PRIORITY 3RTO LNX;pri_baz BAZ pri_baz PRIORITY 3RTO LNX;pri_foo FOO pri_foo PRIORITY 3RTO LNX;priority PRI priority PRIORITY 3RTO LNX;prmgrp PRMGRP nop noop 12RPO HPU;prmid PRMID nop noop 12RPO HPU;project PROJECT nop noop 12LPO SUN;projid PROJID nop noop 5RPO SUN;pset PSET nop noop 4RTO DEC;psr PSR psr PROCESSOR 3RTO DEC;pss PSS pss SMAP_PSS 5RPO XXX;psxpri PPR nop noop 3RTO DEC;rbytes RBYTES rbytes IO_READ_BYTES 5RTO LNX;rchars RCHARS rchars IO_READ_CHARS 5RTO LNX;re RE nop noop 3RAN BSD;resident RES nop MEM_RES_PGS 5RPO LNX;rgid RGID rgid ID_RGID 5RET XXX;rgroup RGROUP rgroup ID_RGROUP 8SET U98;rlink RLINK nop noop 8RAN BSD;rops ROPS rops IO_READ_OPS 5RTO LNX;rss RSS rss VM_RSS 5RPO XXX;rssize RSS rss VM_RSS 5RPO DEC;rsz RSZ rss VM_RSS 5RPO BSD;rtprio RTPRIO rtprio PRIORITY_RT 6RTO BSD;ruid RUID ruid ID_RUID 5RET XXX;ruser RUSER ruser ID_RUSER 8SET U98;s S s STATE 1LTO SUN;sched SCH sched SCHED_CLASS 3RTO AIX;scnt SCNT nop noop 4RAN DEC;scount SC nop noop 4RAN AIX;seat SEAT sd_seat SD_SEAT 11LET LNX;sess SESS sess ID_SESSION 5R+PO XXX;session SESS sess ID_SESSION 5R+PO LNX;sgi_p P sgi_p STATE 1RTO LNX;sgi_rss RSS rss VM_RSS 4LPO LNX;sgid SGID sgid ID_SGID 5RET LNX;sgroup SGROUP sgroup ID_SGROUP 8SET LNX;share - nop noop 1RPO LNX;sid SID sess ID_SESSION 5R+PO XXX;sig PENDING sig SIGNALS 9GET XXX;sig_block BLOCKED sigmask SIGBLOCKED 9GTO LNX;sig_catch CATCHED sigcatch SIGCATCH 9GTO LNX;sig_ignore IGNORED sigignore SIGIGNORE 9GTO LNX;sig_pend SIGNAL sig SIGNALS 9GET LNX;sigcatch CAUGHT sigcatch SIGCATCH 9GTO XXX;sigignore IGNORED sigignore SIGIGNORE 9GTO XXX;sigmask BLOCKED sigmask SIGBLOCKED 9GTO XXX;size SIZE swapable VSIZE_BYTES 5RPO SCO;sl SL nop noop 3RAN XXX;slice SLICE sd_slice SD_SLICE 31LET LNX;spid SPID tasks ID_PID 5R+TO SGI;stackp STACKP stackp ADDR_STACK_START 16RPO LNX;start STARTED start TICS_BEGAN 8RET XXX;start_code S_CODE nop ADDR_CODE_START 16RPO LNx;start_stack STACKP stackp ADDR_STACK_START 16RPO LNX;start_time START stime TICS_BEGAN 5RET LNx;stat STAT stat STATE 4LTO BSD;state S s STATE 1LTO XXX;status STATUS nop noop 6RAN DEC;stime STIME stime TICS_BEGAN 5RET XXX;suid SUID suid ID_SUID 5RET LNx;supgid SUPGID supgid SUPGIDS 20UPO LNX;supgrp SUPGRP supgrp SUPGROUPS 40UPO LNX;suser SUSER suser ID_SUSER 8SET LNx;svgid SVGID sgid ID_SGID 5RET XXX;svgroup SVGROUP sgroup ID_SGROUP 8SET LNX;svuid SVUID suid ID_SUID 5RET XXX;svuser SVUSER suser ID_SUSER 8SET LNX;systime SYSTEM nop noop 6RET DEC;sz SZ sz VM_SIZE 5RPO HPU;taskid TASKID nop noop 5R+TO SUN;tdev TDEV nop noop 4RAN XXX;tgid TGID procs ID_TGID 5R+PO LNX;thcount THCNT nlwp NLWP 5RPO AIX;tid TID tasks ID_PID 5R+TO AIX;time TIME time TIME_ALL 8RET U98;timens TIMENS timens NS_TIME 10RET LNX;timeout TMOUT nop noop 5RAN LNX;times TIME times TIME_ALL 8RET LNX;tmout TMOUT nop noop 5RAN LNX;tname TTY tty8 TTY_NAME 8LPO DEC;tpgid TPGID tpgid ID_TPGID 5R+PO XXX;trs TRS trs VSIZE_BYTES 4RPO AIX;trss TRSS trs VSIZE_BYTES 4RPO BSD;tsess TSESS nop noop 5R+PO BSD;tsession TSESS nop noop 5R+PO DEC;tsid TSID nop noop 5R+PO BSD;tsig PENDING tsig SIGPENDING 9GET BSD;tsiz TSIZ tsiz VSIZE_BYTES 4RPO BSD;tt TT tty8 TTY_NAME 8LPO BSD;tty TT tty8 TTY_NAME 8LPO U98;tty4 TTY tty4 TTY_NAME 4LPO LNX;tty8 TTY tty8 TTY_NAME 8LPO LNX;u_procp UPROCP nop noop 6RAN DEC;ucmd CMD comm CMD 15UPO DEC;ucomm COMMAND comm CMD 15UPO XXX;uid UID euid ID_EUID 5RET XXX;uid_hack UID euser ID_EUSER 8SET XXX;umask UMASK nop noop 5RAN DEC;uname USER euser ID_EUSER 8SET DEC;unit UNIT sd_unit SD_UNIT 31LET LNX;upr UPR nop noop 3RTO BSD;uprocp UPROCP nop noop 8RAN BSD;user USER euser ID_EUSER 8SET U98;userns USERNS userns NS_USER 10RET LNX;usertime USER nop noop 4RET DEC;usrpri UPR nop noop 3RTO DEC;uss USS uss SMAP_PRV_TOTAL 5RPO XXX;util C c UTILIZATION 2RET SGI;utime UTIME nop TICS_USER 6RET LNx;utsns UTSNS utsns NS_UTS 10RET LNX;uunit UUNIT sd_uunit SD_UUNIT 31LET LNX;vm_data DATA nop VM_DATA 5RPO LNx;vm_exe EXE nop VM_EXE 5RPO LNx;vm_lib LIB nop VM_LIB 5RPO LNx;vm_lock LCK nop VM_RSS_LOCKED 3RPO LNx;vm_stack STACK nop VM_STACK 5RPO LNx;vsize VSZ vsz VSIZE_BYTES 6RPO DEC;vsz VSZ vsz VM_SIZE 6RPO U98;wbytes WBYTES wbytes IO_WRITE_BYTES 5RTO LNX;wcbytes WCBYTES wcbytes IO_WRITE_CBYTES 5RTO LNX;wchan WCHAN wchan WCHAN_NAME 6WTO XXX;wchars WCHARS wchars IO_WRITE_CHARS 5RTO LNX;wname WCHAN wchan WCHAN_NAME 6WTO SGI;wops WOPS wops IO_WRITE_OPS 5RTO LNX;xstat XSTAT nop noop 5RAN BSD;zone ZONE context ID_TGID 31LET SUN;zoneid ZONEID nop noop 31RET SUN;~ - nop noop 1RAN LNX';
const FMT = new Map();
for (const r of FMT_TABLE.split(';')) {
  const [spec, head, pr, sr, wf, vendor] = r.split(' ');
  const m = /^(\d+)([SLRUWG])(\+?)(TO|PO|ET|AN)$/.exec(wf);
  FMT.set(spec, { spec, head, pr, sr, width: +m[1], just: m[2], pidmax: !!m[3], pf: m[4], vendor });
}
const MACROS = Object.fromEntries('DFMT pid,tname,state,cputime,cmd;DefBSD pid,tname,stat,bsdtime,args;DefSysV pid,tname,time,cmd;END_BSD state,tname,cputime,comm;END_SYS5 state,tname,time,command;F5FMT uname,pid,ppid,c,start,tname,time,cmd;FB_ pid,tt,stat,time,command;FB_j user,pid,ppid,pgid,sess,jobc,stat,tt,time,command;FB_l uid,pid,ppid,cpu,pri,nice,vsz,rss,wchan,stat,tt,time,command;FB_u user,pid,pcpu,pmem,vsz,rss,tt,stat,start,time,command;FB_v pid,stat,time,sl,re,pagein,vsz,rss,lim,tsiz,pcpu,pmem,command;FD_ pid,tty,time,comm;FD_f user,pid,ppid,start_time,tty,time,comm;FD_fj user,pid,ppid,start_time,tty,time,pgid,sid,comm;FD_j pid,tty,time,pgid,sid,comm;FD_l flags,state,uid,pid,ppid,priority,nice,vsz,wchan,tty,time,comm;FD_lj flags,state,uid,pid,ppid,priority,nice,vsz,wchan,tty,time,pgid,sid,comm;FL5FMT f,state,uid,pid,ppid,pcpu,pri,nice,rss,wchan,start,time,command;FLASK_context pid,context,command;HP_ pid,tty,time,comm;HP_f user,pid,ppid,cpu,stime,tty,time,args;HP_fl flags,state,user,pid,ppid,cpu,intpri,nice,addr,sz,wchan,stime,tty,time,args;HP_l flags,state,uid,pid,ppid,cpu,intpri,nice,addr,sz,wchan,tty,time,comm;J390 pid,sid,pgrp,tname,atime,args;JFMT user,pid,ppid,pgid,sess,jobc,state,tname,cputime,command;L5FMT f,state,uid,pid,ppid,c,pri,nice,addr,sz,wchan,tt,time,ucmd;LFMT uid,pid,ppid,cp,pri,nice,vsz,rss,wchan,state,tname,cputime,command;OL_X pid,start_stack,esp,eip,timeout,alarm,stat,tname,bsdtime,args;OL_j ppid,pid,pgid,sid,tname,tpgid,stat,uid,bsdtime,args;OL_l flags,uid,pid,ppid,priority,nice,vsz,rss,wchan,stat,tname,bsdtime,args;OL_m pid,tname,majflt,minflt,m_trs,m_drs,m_size,m_swap,rss,m_share,vm_lib,m_dt,args;OL_s uid,pid,pending,sig_block,sig_ignore,caught,stat,tname,bsdtime,args;OL_u user,pid,pcpu,pmem,vsz,rss,tname,stat,start_time,bsdtime,args;OL_v pid,tname,stat,bsdtime,maj_flt,m_trs,m_drs,rss,pmem,args;RD_ pid,tname,state,bsdtime,comm;RD_f uid,pid,ppid,start_time,tname,bsdtime,args;RD_fj uid,pid,ppid,start_time,tname,bsdtime,pgid,sid,args;RD_j pid,tname,state,bsdtime,pgid,sid,comm;RD_l flags,state,uid,pid,ppid,priority,nice,wchan,tname,bsdtime,comm;RD_lj flags,state,uid,pid,ppid,priority,nice,wchan,tname,bsdtime,pgid,sid,comm;RUSAGE minflt,majflt,nswap,inblock,oublock,msgsnd,msgrcv,nsigs,nvcsw,nivcsw;SCHED user,pcpu,pri,usrpri,nice,psxpri,psr,policy,pset;SFMT uid,pid,cursig,sig,sigmask,sigignore,sigcatch,stat,tname,command;Std_f uid_hack,pid,ppid,c,stime,tname,time,cmd;Std_fl f,s,uid_hack,pid,ppid,c,opri,ni,addr,sz,wchan,stime,tname,time,cmd;Std_l f,s,uid,pid,ppid,c,opri,ni,addr,sz,wchan,tname,time,ucmd;THREAD user,pcpu,pri,scnt,wchan,usertime,systime;UFMT uname,pid,pcpu,pmem,vsz,rss,tt,state,start,time,command;VFMT pid,tt,state,time,sl,pagein,vsz,rss,pcpu,pmem,command;~ ~'.split(';').filter(Boolean).map((x) => x.split(' ')));
const AIX = { C: ['pcpu', '%CPU'], G: ['group', 'GROUP'], P: ['ppid', 'PPID'], U: ['user', 'USER'], a: ['args', 'COMMAND'], c: ['comm', 'COMMAND'], g: ['rgroup', 'RGROUP'], n: ['nice', 'NI'],
  p: ['pid', 'PID'], r: ['pgid', 'PGID'], t: ['etime', 'ELAPSED'], u: ['ruser', 'RUSER'], x: ['time', 'TIME'], y: ['tty', 'TTY'], z: ['vsz', 'VSZ'] };
const SHORTSORT = { C: 'pcpu', G: 'tpgid', J: 'cstime', M: 'maj_flt', N: 'cmaj_flt', P: 'ppid', R: 'resident', S: 'share', T: 'start_time', U: 'uid', c: 'cmd', f: 'flags', g: 'pgrp',
  j: 'cutime', k: 'utime', m: 'min_flt', n: 'cmin_flt', o: 'session', p: 'pid', r: 'rss', s: 'size', t: 'tty', u: 'user', v: 'vsize', y: 'priority' };

// 旗標（src/ps/common.h）
const TF_B_H = 1, TF_B_m = 2, TF_U_m = 4, TF_U_T = 8, TF_U_L = 0x10, TF_show_proc = 0x100, TF_show_task = 0x200, TF_show_both = 0x400, TF_loose_tasks = 0x800, TF_must_use = 0x4000;
const SS_B_x = 1, SS_B_g = 2, SS_U_d = 4, SS_U_a = 8, SS_B_a = 0x10;
const FF_Uf = 1, FF_Ul = 4, FF_Bj = 8, FF_Bl = 0x10, FF_Bs = 0x20, FF_Bu = 0x40, FF_Bv = 0x80, FF_LX = 0x100, FF_Lm = 0x200, FF_Fc = 0x400;
const FM_c = 1, FM_j = 2, FM_y = 4, FM_P = 0x10, FM_M = 0x20, FM_F = 0x80;
const SF_U_O = 1, SF_U_o = 2, SF_B_O = 3, SF_B_o = 4, SF_B_m = 5, SF_G_sort = 6, SF_G_format = 7;
const HEAD_SINGLE = 0, HEAD_NONE = 1, HEAD_MULTI = 2;
const PER_OLD_m = 0x40;

// ───────────── 說明 ─────────────
const HELP = {
  s: ['', 'Basic options:', ' -A, -e               all processes', ' -a                   all with tty, except session leaders', '  a                   all with tty, including other users',
    ' -d                   all except session leaders', ' -N, --deselect       negate selection', '  r                   only running processes', '  T                   all processes on this terminal',
    '  x                   processes without controlling ttys'],
  l: ['', 'Selection by list:', ' -C <command>         command name', ' -G, --Group <GID>    real group id or name', ' -g, --group <group>  session or effective group name',
    ' -p, p, --pid <PID>   process id', '        --ppid <PID>  parent process id', ' -q, q, --quick-pid <PID>', '                      process id (quick mode)',
    ' -s, --sid <session>  session id', ' -t, t, --tty <tty>   terminal', ' -u, U, --user <UID>  effective user id or name', ' -U, --User <UID>     real user id or name', '',
    '  The selection options take as their argument either:', '    a comma-separated list e.g. \'-u root,nobody\' or', '    a blank-separated list e.g. \'-p 123 4567\''],
  o: ['', 'Output formats:', ' -D <format>          date format for lstart', ' -F                   extra full', ' -f                   full-format, including command lines',
    '  f, --forest         ascii art process tree', ' -H                   show process hierarchy', ' -j                   jobs format', '  j                   BSD job control format',
    ' -l                   long format', '  l                   BSD long format', ' -M, Z                add security data (for SELinux)', ' -O <format>          preloaded with default columns',
    '  O <format>          as -O, with BSD personality', ' -o, o, --format <format>', '                      user-defined format', '  -P                  add psr column',
    '  s                   signal format', '  u                   user-oriented format', '  v                   virtual memory format', '  X                   register format',
    ' -y                   do not show flags, show rss vs. addr (used with -l)', '     --context        display security context (for SELinux)', '     --headers        repeat header lines, one per page',
    '     --no-headers     do not print header at all', '     --cols, --columns, --width <num>', '                      set screen width', '     --rows, --lines <num>', '                      set screen height',
    '     --signames       display signal masks using signal names'],
  t: ['', 'Show threads:', '  H                   as if they were processes', ' -L                   possibly with LWP and NLWP columns', ' -m, m                after processes', ' -T                   possibly with SPID column'],
  m: ['', 'Miscellaneous options:', ' -c                   show scheduling class with -l option', '  c                   show true command name', '  e                   show the environment after command',
    '  k,    --sort        specify sort order as: [+|-]key[,[+|-]key[,...]]', '  L                   show format specifiers', '  n                   display numeric uid and wchan',
    '  S,    --cumulative  include some dead child process data', ' -y                   do not show flags, show rss (only with -l)', ' -V, V, --version     display version information and exit',
    ' -w, w                unlimited output width', '', '        --help <simple|list|output|threads|misc|all>', '                      display help and exit'],
};
const HELP_WORDS = { simple: 's', s: 's', list: 'l', l: 'l', output: 'o', o: 'o', threads: 't', t: 't', misc: 'm', m: 'm', all: 'a', a: 'a' };
function helpLines(opt) {
  const sec = HELP_WORDS[opt] || null, out = ['', 'Usage:', ' ps [options]'];
  for (const k of ['s', 'l', 'o', 't', 'm']) if (sec === k || sec === 'a') out.push(...HELP[k]);
  if (!sec) out.push('', " Try 'ps --help <simple|list|output|threads|misc|all>'", "  or 'ps --help <s|l|o|t|m|a>'", ' for additional help text.');
  out.push('', 'For more details see ps(1).');
  return out;
}
export const PS_VERSION = 'ps from procps-ng 4.0.4';

/** strtoul(str, &end, 0)：十進位、0x 十六進位、0 開頭八進位；回傳 { n, rest } */
function strtoul(s) {
  const m = /^\s*([+-]?)(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)/.exec(s);
  if (!m) return { n: 0, rest: s, none: true };
  const body = m[2], v = /^0[xX]/.test(body) ? parseInt(body, 16) : body.length > 1 && body[0] === '0' ? parseInt(body, 8) : parseInt(body, 10);
  return { n: m[1] === '-' ? 2 ** 64 - v : v, rest: s.slice(m[0].length) };
}

/**
 * ps。argv 不含 ps 本身；c：{ tab（procTable）, mem（memInfo）, now（毫秒）, zone, euid（sudo 是 0）, tty（這個終端機：tty1，sudo 的話是它開的 pts/0）,
 *   cols（終端機的寬度，不是終端機是 0）, rows, env（匯出的環境變數）, acct（帳號：name(uid)、uidOf(name)、group(gid)、gidOf(name)）, devs（/dev 底下的裝置） }
 * 回傳 { out, err, code }
 */
export function psCmd(argv, c) {
  const P = parseAll(argv, c);
  if (P.exit) return P.exit;
  return runPs(P, c);
}

// ───────────── 參數 ─────────────
function freshState() {
  return { all: 0, bsdC: 0, bsdE: 0, forest: 0, fflags: 0, fmods: 0, header: HEAD_SINGLE, deadKids: 0, negate: 0, running: 0, sel: [], simple: 0, wCount: 0,
    threads: 0, preferBsd: 0, sf: [], unixF: 0, lstartFmt: null, screenCols: null, screenRows: null, wcNum: 0, userNum: 0, signames: 0, personality: 0 };
}
const ok = (out, code = 0) => ({ out, err: [], code });

function parseAll(argv, c) {
  const args = ['ps', ...argv], argc = args.length;
  let S, force = false;
  const devStat = (path) => (c.devs || {})[path] || null;

  /** 一次解析；回傳錯誤訊息或 null（遇到 --help、-V 這種直接結束的：S.exit） */
  const pass = () => {
    S = freshState();
    if (force) { S.preferBsd = 1; S.personality |= PER_OLD_m; }
    let i = 0, flag = '', pos = 0;
    const exclusive = (x) => (argc !== 2 || args[1] !== x ? `the option is exclusive: ${x}` : null);
    const optArg = () => {
      if (pos + 1 < flag.length) { const a = flag.slice(pos + 1); pos = flag.length; return a; }
      if (i + 2 > argc) return null;
      if (args[i + 1] === '') return null;
      pos = flag.length;
      return args[++i];
    };
    const list = (arg, fn, type) => {
      const r = parseList(arg, fn);
      if (r.err) return r.err;
      S.sel.push({ type, items: r.items });
      return null;
    };
    const parsePid = (s) => { const { n, rest } = strtoul(s); if (rest !== '') return { err: 'process ID list syntax error' }; if (n < 1 || n > 0x7fffffff) return { err: 'process ID out of range' }; return { v: n }; };
    const parseUid = (s) => {
      let { n, rest } = strtoul(s);
      if (rest !== '' || /^\s*$/.test(s)) { const u = c.acct.uidOf(s); if (u == null) { if (!S.negate) return { err: 'user name does not exist' }; n = -1; } else n = u; }
      if (!S.negate && n > 0xfffffffe) return { err: 'user ID out of range' };
      return { v: n };
    };
    const parseGid = (s) => {
      let { n, rest } = strtoul(s);
      if (rest !== '' || /^\s*$/.test(s)) { const g = c.acct.gidOf(s); if (g == null) { if (!S.negate) return { err: 'group name does not exist' }; n = -1; } else n = g; }
      if (!S.negate && n > 0xfffffffe) return { err: 'group ID out of range' };
      return { v: n };
    };
    const parseCmd = (s) => ({ v: s.slice(0, 63) });
    const parseTty = (s) => {
      const found = (p) => { const d = devStat(p); if (!d) return null; return d.chr ? { v: d.dev } : { err: 'list member was not a TTY' }; };
      if (s[0] === '/') return found(s) || { err: 'TTY could not be found' };
      for (const p of [`/dev/pts/${s}`, `/dev/${s}`, `/dev/tty${s}`, `/dev/pty${s}`, `/dev/${s}nsole`]) { const r = found(p); if (r) return r; }
      if (s === '-' || s === '?') return { v: 0 };
      return { err: 'TTY could not be found' };
    };
    const ourTty = () => S.sel.push({ type: 'tty', items: [c.ttyDev || 0] });

    const sysv = () => {
      for (pos = 1; pos < flag.length; pos++) {
        const ch = flag[pos];
        let a, e;
        switch (ch) {
          case 'A': case 'e': S.all = 1; break;
          case 'C': a = optArg(); if (a == null) return 'list of command names must follow -C'; return list(a, parseCmd, 'comm');
          case 'D': a = optArg(); if (a == null) return 'date format must follow -D'; S.lstartFmt = a; break;
          case 'F': S.fmods |= FM_F; S.fflags |= FF_Uf; S.unixF = 1; break;
          case 'G': a = optArg(); if (a == null) return 'list of real groups must follow -G'; return list(a, parseGid, 'rgid');
          case 'H': S.forest = 'u'; break;
          case 'L': S.threads |= TF_U_L; break;
          case 'M': case 'Z': S.fmods |= FM_M; break;
          case 'N': S.negate = 1; break;
          case 'O': a = optArg(); if (a == null) return 'format or sort specification must follow -O'; S.sf.push({ text: a, code: SF_U_O }); return null;
          case 'P': S.fmods |= FM_P; break;
          case 'T': S.threads |= TF_U_T; break;
          case 'U': a = optArg(); if (a == null) return 'list of real users must follow -U'; return list(a, parseUid, 'ruid');
          case 'V': e = exclusive('-V'); if (e) return e; S.exit = ok([PS_VERSION]); return null;
          case 'a': S.simple |= SS_U_a; break;
          case 'c': S.fmods |= FM_c; break;
          case 'd': S.simple |= SS_U_d; break;
          case 'f': S.fflags |= FF_Uf; S.unixF = 1; break;
          case 'g': {
            a = optArg();
            if (a == null) return 'list of session leaders OR effective group names must follow -g';
            if (!list(a, parsePid, 'sess')) return null;
            if (!list(a, parseGid, 'egid')) return null;
            return 'list of session leaders OR effective group IDs was invalid';
          }
          case 'j': S.fmods |= FM_j; break;
          case 'l': S.fflags |= FF_Ul; break;
          case 'm': S.threads |= TF_U_m; break;
          case 'o': a = optArg(); if (a == null) return 'format specification must follow -o'; S.sf.push({ text: a, code: SF_U_o }); return null;
          case 'p': a = optArg(); if (a == null) return 'list of process IDs must follow -p'; return list(a, parsePid, 'pid');
          case 'q': a = optArg(); if (a == null) return 'List of process IDs must follow -q.'; return list(a, parsePid, 'quick');
          case 's': a = optArg(); if (a == null) return 'list of session IDs must follow -s'; return list(a, parsePid, 'sess');
          case 't': a = optArg(); if (a == null) return 'list of terminals (pty, tty...) must follow -t'; return list(a, parseTty, 'tty');
          case 'u': a = optArg(); if (a == null) return 'list of users must follow -u'; return list(a, parseUid, 'euid');
          case 'w': S.wCount++; break;
          case 'x': return 'must set personality to get -x option';
          case 'y': S.fmods |= FM_y; break;
          case '-': return "embedded '-' among SysV options makes no sense";
          default: return 'unsupported SysV option';
        }
      }
      return null;
    };
    const bsd = () => {
      pos = flag[0] === '-' ? 0 : -1;
      while (++pos < flag.length) {
        const ch = flag[pos];
        let a, e;
        if (ch >= '0' && ch <= '9') return list(flag.slice(pos), parsePid, 'pid');
        switch (ch) {
          case 'H': S.threads |= TF_B_H; break;
          case 'L': e = exclusive('L'); if (e) return e; S.exit = ok([...FMT.values()].filter((f) => f.pr !== 'nop' && f.spec !== '~').map((f) => `${f.spec.slice(0, 12).padEnd(12)} ${f.head.slice(0, 8).padEnd(8)}`)); return null;
          case 'M': S.threads |= TF_B_m; break;
          case 'O': a = optArg(); if (a == null) return 'format or sort specification must follow O'; S.sf.push({ text: a, code: SF_B_O }); return null;
          case 'S': S.deadKids = 1; break;
          case 'T': ourTty(); break;
          case 'U': a = optArg(); if (a == null) return 'list of users must follow U'; return list(a, parseUid, 'euid');
          case 'V': e = exclusive('V'); if (e) return e; S.exit = ok([PS_VERSION]); return null;
          case 'W': return 'obsolete W option not supported (you have a /dev/drum?)';
          case 'X': S.fflags |= FF_LX; break;
          case 'Z': S.fmods |= FM_M; break;
          case 'a': S.simple |= SS_B_a; break;
          case 'c': S.bsdC = 1; break;
          case 'e': S.bsdE = 1; break;
          case 'f': S.forest = 'b'; break;
          case 'g': S.simple |= SS_B_g; break;
          case 'h': if (S.header) return 'only one heading option may be specified'; S.header = HEAD_NONE; break;
          case 'j': S.fflags |= FF_Bj; break;
          case 'k': a = optArg(); if (a == null) return "long sort specification must follow 'k'"; S.sf.push({ text: a, code: SF_G_sort }); S.gnuSort = 1; return null;
          case 'l': S.fflags |= FF_Bl; break;
          case 'm': if (S.personality & PER_OLD_m) { S.fflags |= FF_Lm; break; } S.threads |= TF_B_m; break;
          case 'n': S.wcNum = 1; S.userNum = 1; break;
          case 'o': a = optArg(); if (a == null) return 'format specification must follow o'; S.sf.push({ text: a, code: SF_B_o }); return null;
          case 'p': a = optArg(); if (a == null) return 'list of process IDs must follow p'; return list(a, parsePid, 'pid');
          case 'q': a = optArg(); if (a == null) return 'List of process IDs must follow q.'; return list(a, parsePid, 'quick');
          case 'r': S.running = 1; break;
          case 's': S.fflags |= FF_Bs; break;
          case 't': a = optArg(); if (a == null) { ourTty(); return null; } return list(a, parseTty, 'tty');
          case 'u': S.fflags |= FF_Bu; break;
          case 'v': S.fflags |= FF_Bv; break;
          case 'w': S.wCount++; break;
          case 'x': S.simple |= SS_B_x; break;
          case '-': return "embedded '-' among BSD options makes no sense";
          default: return 'unsupported option (BSD syntax)';
        }
      }
      return null;
    };
    const gnu = () => {
      const s = flag.slice(2), sl = s.search(/[:=]|$/);
      if (sl > 15) return 'unknown gnu long option';
      const name = s.slice(0, sl), tail = s.slice(sl);
      const gnuArg = () => {
        if (tail[0] === '=' || tail[0] === ':') return tail.slice(1); // grab_gnu_arg：--sort= 給的是空字串
        if (tail) return null;
        if (i + 2 > argc || args[i + 1] === '') return null;
        return args[++i];
      };
      const noArg = (msg) => (tail ? msg : null);
      const head = (t, opt) => { const e = noArg(`option --${opt} does not take an argument`); if (e) return e; if (S.header) return 'only one heading option may be specified'; S.header = t; return null; };
      const num = (set, msg) => { const a = gnuArg(); if (a) { const { n, rest } = strtoul(a); if (!rest && n > 0 && n < 2000000000) { set(n); return null; } } return msg; };
      let a;
      switch (name) {
        case 'Group': a = gnuArg(); if (a == null) return 'list of real groups must follow --Group'; return list(a, parseGid, 'rgid');
        case 'User': a = gnuArg(); if (a == null) return 'list of real users must follow --User'; return list(a, parseUid, 'ruid');
        case 'cols': case 'width': case 'columns': return num((n) => { S.screenCols = n; }, 'number of columns must follow --cols, --width, or --columns');
        case 'cumulative': if (tail) return 'option --cumulative does not take an argument'; S.deadKids = 1; return null;
        case 'date-format': a = gnuArg(); if (a == null) return 'date format must follow --date-format'; S.lstartFmt = a; return null;
        case 'deselect': if (tail) return 'option --deselect does not take an argument'; S.negate = 1; return null;
        case 'no-header': case 'no-headers': case 'no-heading': case 'no-headings': case 'noheader': case 'noheaders': case 'noheading': case 'noheadings': return head(HEAD_NONE, 'no-heading');
        case 'header': case 'headers': case 'heading': case 'headings': return head(HEAD_MULTI, 'heading');
        case 'forest': if (tail) return 'option --forest does not take an argument'; S.forest = 'g'; return null;
        case 'format': a = gnuArg(); if (a == null) return 'format specification must follow --format'; S.sf.push({ text: a, code: SF_G_format }); return null;
        case 'group': a = gnuArg(); if (a == null) return 'list of effective groups must follow --group'; return list(a, parseGid, 'egid');
        case 'help': a = gnuArg(); S.exit = ok(helpLines(a)); return null;
        case 'info': { const e = exclusive('--info'); if (e) return e; S.exit = { out: [], err: infoLines(c), code: 0 }; return null; }
        case 'pid': a = gnuArg(); if (a == null) return 'list of process IDs must follow --pid'; return list(a, parsePid, 'pid');
        case 'quick-pid': a = gnuArg(); if (a == null) return 'List of process IDs must follow --quick-pid.'; return list(a, parsePid, 'quick');
        case 'ppid': a = gnuArg(); if (a == null) return 'list of process IDs must follow --ppid'; return list(a, parsePid, 'ppid');
        case 'rows': case 'lines': return num((n) => { S.screenRows = n; }, 'number of rows must follow --rows or --lines');
        case 'sid': a = gnuArg(); if (a == null) return 'some sid thing(s) must follow --sid'; return list(a, parsePid, 'sess');
        case 'signames': S.signames = 1; return null;
        case 'sort': a = gnuArg(); if (a == null) return 'long sort specification must follow --sort'; S.sf.push({ text: a, code: SF_G_sort }); S.gnuSort = 1; return null;
        case 'tty': a = gnuArg(); if (a == null) return 'list of ttys must follow --tty'; return list(a, parseTty, 'tty');
        case 'user': a = gnuArg(); if (a == null) return 'list of effective users must follow --user'; return list(a, parseUid, 'euid');
        case 'version': { const e = exclusive('--version'); if (e) return e; S.exit = ok([PS_VERSION]); return null; }
        case 'context': S.fflags |= FF_Fc; return null;
        default: return 'unknown gnu long option';
      }
    };
    const trailing = () => {
      const pids = [], grps = [], sids = [];
      for (; i < argc; i++) {
        const d = args[i];
        const r = d[0] === '-' ? parsePid(d.slice(1)) : d[0] === '+' ? parsePid(d.slice(1)) : parsePid(d);
        if (r.err) return r.err;
        (d[0] === '-' ? grps : d[0] === '+' ? sids : pids).push(r.v);
      }
      if (pids.length) S.sel.push({ type: 'pid', items: pids });
      if (grps.length) S.sel.push({ type: 'pgrp', items: grps });
      if (sids.length) S.sel.push({ type: 'sess', items: sids });
      return null;
    };
    for (i = 1; i < argc; i++) {
      flag = args[i];
      const at = argType(flag);
      let e = null;
      if (at === 'gnu') e = gnu();
      else if (at === 'sysv' && !force) e = sysv();
      // 第二次（當 BSD 再解析一次）的時候，沒有 - 的 BSD 選項反而算錯（parse_all_options 的「way bad」）
      else if (at === 'bsd' && force) return 'way bad';
      else if (at === 'sysv' || at === 'bsd') { S.preferBsd = 1; e = bsd(); }
      else if (at === 'pid' || at === 'pgrp' || at === 'sess') { S.preferBsd = 1; e = trailing(); }
      else return 'garbage option';
      if (e) return e;
      if (S.exit) return null;
    }
    return threadCheck(S) || processSf(S, c) || selectBits(S);
  };

  let err = pass();
  if (S.exit) return S;
  if (err) {
    const first = err;
    force = true;
    err = pass();
    if (S.exit) return S;
    if (err) return { exit: { out: [], err: [`error: ${first}`, ...helpLines(null)], code: 1 } };
  }
  // choose_dimensions
  S.cols = S.screenCols ?? screenCols(c);
  if (S.wCount && S.cols < 132) S.cols = 132;
  if (S.wCount > 1) S.cols = OUTBUF;
  S.rows = S.screenRows ?? c.rows ?? 24;
  // arg_check_conflicts
  const q = S.sel.filter((x) => x.type === 'quick').length;
  const bad = (t) => ({ exit: { out: [], err: [t], code: 1 } });
  if (q > 1) return bad('q/-q/--quick-pid can only be used once.');
  if (q && S.sel.length > q) return bad('q/-q/--quick-pid cannot be combined with other selection options.');
  if (q && S.forest) return bad('q/-q/--quick-pid cannot be used together with forest type listings.');
  if (q && S.sort.length) return bad('q/-q,--quick-pid cannot be used together with sort options.');
  if (q && S.negate) return bad('q/-q/--quick-pid cannot be used together with negation switches.');
  return S;
}

function argType(s) {
  const a = s[0] || '', b = s[1] || '', d = s[2] || '';
  const letter = (x) => /^[a-zA-Z]$/.test(x);
  if (letter(a)) return 'bsd';
  if (/^[0-9]$/.test(a)) return 'pid';
  if (a === '+') return 'sess';
  if (a !== '-') return 'fail';
  if (letter(b)) return 'sysv';
  if (/^[0-9]$/.test(b)) return 'pgrp';
  if (b !== '-') return 'fail';
  if (letter(d)) return 'gnu';
  return 'fail';
}

/** parse_list：逗號、空白、tab 隔開；空的項目是 improper list */
function parseList(arg, fn) {
  const s = String(arg);
  let need = true;
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    if (ch === ' ' || ch === ',' || ch === '\t') { if (need) return { err: 'improper list' }; need = true; } else need = false;
  }
  if (need || !s.length) return { err: 'improper list' };
  const items = [];
  for (const w of s.split(/[ ,\t]/)) { const r = fn(w); if (r.err) return { err: r.err }; items.push(r.v); }
  return { items };
}

function screenCols(c) {
  let cols = c.cols ? c.cols : OUTBUF;
  const e = c.env && c.env.COLUMNS;
  if (e) { const { n, rest } = strtoul(e); if (!rest && n > 0 && n < OUTBUF) cols = n; }
  return cols;
}

function threadCheck(S) {
  if (!S.threads) { S.threads = TF_show_proc; return null; }
  if (S.forest) return 'thread display conflicts with forest display';
  const t = S.threads;
  if ((t & TF_B_H) && (t & (TF_B_m | TF_U_m))) return "thread flags conflict; can't use H with m or -m";
  if ((t & TF_B_m) && (t & TF_U_m)) return "thread flags conflict; can't use both m and -m";
  if ((t & TF_U_L) && (t & TF_U_T)) return "thread flags conflict; can't use both -L and -T";
  if (t & TF_B_H) S.threads |= TF_show_proc | TF_loose_tasks;
  if (t & (TF_B_m | TF_U_m)) S.threads |= TF_show_proc | TF_show_task | TF_show_both;
  if (t & (TF_U_T | TF_U_L)) {
    if (t & (TF_B_m | TF_U_m | TF_B_H)) S.threads |= TF_must_use;
    else S.threads |= TF_show_task;
  }
  return null;
}

/** do_one_spec：一個欄位或一組（macro）；override 是 = 後面的標題 */
function oneSpec(spec, override) {
  const f = FMT.get(spec);
  if (f) {
    let w = f.pidmax ? Math.max(PID_LEN, f.head.length) : f.width;
    if (override != null) w = Math.max(w, override.length);
    return [{ ...f, width: w, name: override != null ? override : f.head }];
  }
  const m = MACROS[spec];
  if (m) return m.split(',').flatMap((x) => oneSpec(x, override) || []);
  return null;
}

/** format_parse：-o 的清單（逗號、空白、tab、換行隔開；最後可以多一個分隔字元）；失敗而且有 % 的話當 AIX 的格式再試 */
function formatParse(text) {
  const fail = (err) => (text.includes('%') ? aixParse(text) : { err });
  const seps = ' ,\t\n';
  let need = true, items = 0;
  for (let k = 0; k < text.length; k++) {
    if (seps.includes(text[k])) { if (need) return fail('improper format list'); need = true; } else { if (need) items++; need = false; }
  }
  if (!text.length) return fail('improper format list');
  if (!items) return fail('empty format list');
  let s = text;
  if (need) s = s.slice(0, -1); // 最後一個分隔字元
  const out = [];
  let walk = s;
  while (items--) {
    let item;
    const sep = walk.search(/[ ,\t\n]/);
    if (items && sep >= 0) { item = walk.slice(0, sep); walk = walk.slice(sep + 1); } else { item = walk; walk = null; }
    // = 後面的標題可以有逗號（最後一欄）：ps -o pid,args=COMMAND,LINE
    let over = null;
    const eq = item.indexOf('=');
    if (eq >= 0) { over = item.slice(eq + 1); item = item.slice(0, eq); }
    let width = null;
    const co = item.indexOf(':');
    if (co >= 0) {
      const w = item.slice(co + 1);
      item = item.slice(0, co);
      if (!/^[0-9]+$/.test(w) || w[0] === '0' || +w <= 0) return fail('column widths must be unsigned decimal numbers');
      width = +w;
    }
    const nodes = oneSpec(item, over);
    if (!nodes) return fail(`unknown user-defined format specifier "${item}"`);
    if (width != null) { if (nodes.length > 1) return fail('can not set width for a macro (multi-column) format specifier'); nodes[0].width = width; }
    out.push(...nodes);
    if (walk == null) break;
  }
  return { nodes: out };
}
/** AIX 的格式：-o "%p %c"（% 後面一個字母是一欄，中間的空白照印） */
function aixParse(text) {
  // 照 aix_format_parse 的狀態機數有幾項（它會把描述字元後面那個字也當成一段文字：多出來的是空的文字欄）
  let items = 0, k = 0, ch = text[k++];
  for (;;) {
    if (ch === '%') {
      items++; ch = text[k++];
      if (ch && ch !== ' ') continue;
      return { err: 'missing AIX field descriptor' };
    }
    if (!ch) break;
    items++;
    for (;;) { ch = text[k++]; if (ch === '%' || !ch) break; if (ch !== ' ') return { err: 'improper AIX field descriptor' }; }
    if (!ch) break;
  }
  const out = [];
  let w = 0;
  while (items--) {
    if (text[w] === '%') {
      w++;
      if (text[w] === '%') return { err: 'missing AIX field descriptor' };
      const a = AIX[text[w++]];
      if (!a) return { err: 'unknown AIX field descriptor' };
      out.push(...oneSpec(a[0], a[1]));
    } else {
      let end = text.indexOf('%', w);
      if (end < 0) end = text.length;
      const lit = text.slice(w, end);
      w = end;
      out.push({ spec: '', name: lit, width: lit.length, just: 'A', pr: null, pf: 'ET', aix: true });
    }
  }
  return { nodes: out };
}

/** 排序的一項：+ / - 開頭 */
function sortSpec(spec) {
  let rev = false, s = spec;
  if (s[0] === '-') { rev = true; s = s.slice(1); } else if (s[0] === '+') s = s.slice(1);
  const f = FMT.get(s);
  return f ? { sr: f.sr, rev } : null;
}
function longSort(text) {
  let need = true, items = 0;
  for (let k = 0; k < text.length; k++) {
    if (' ,\t\n'.includes(text[k])) { if (need) return { err: 'improper sort list' }; need = true; } else { if (need) items++; need = false; }
  }
  if (!text.length) return { err: 'improper sort list' };
  if (!items) return { err: 'empty sort list' };
  const s = need ? text.slice(0, -1) : text, out = [];
  for (const w of s.split(/[ ,\t\n]/)) { const n = sortSpec(w); if (!n) return { err: 'unknown sort specifier' }; out.push(n); }
  return { keys: out };
}
function verifyShortSort(arg, forest) {
  if (!/^[CGJKMNPRSTUcfgjkmnoprstuvy+-]*$/.test(arg)) return 'bad sorting code';
  const seen = new Set();
  for (let k = 0; k < arg.length; k++) {
    const ch = arg[k];
    if (ch === '+' || ch === '-') { const n = arg[k + 1]; if (!n || n === '+' || n === '-') return 'bad sorting code'; continue; }
    if (ch === 'P' && forest) return 'PPID sort and forest output conflict';
    if (seen.has(ch)) return 'bad sorting code';
    seen.add(ch);
  }
  return null;
}
function shortSort(arg) {
  const out = [];
  let rev = false;
  for (const ch of arg) {
    if (ch === '+') { rev = false; continue; }
    if (ch === '-') { rev = true; continue; }
    const n = SHORTSORT[ch] && sortSpec(SHORTSORT[ch]);
    if (!n) return { err: 'unknown sort specifier' };
    out.push({ sr: n.sr, rev });
    rev = false;
  }
  return { keys: out };
}

/** process_sf_options：-o / -O / O / --sort 的清單變成欄位與排序；沒有的話照 -f -l u j… 組出預設的欄位 */
function processSf(S, c) {
  let parsedFmt = false, parsedSort = false;
  const fmtNodes = [], sortKeys = [];
  for (const sf of S.sf) {
    let r;
    switch (sf.code) {
      case SF_B_o: case SF_G_format: case SF_U_o:
        r = formatParse(sf.text); if (r.err) return r.err; parsedFmt = true; fmtNodes.push(...r.nodes); break;
      case SF_U_O:
        if (parsedFmt) return 'option -O can not follow other format options';
        r = formatParse(sf.text); if (r.err) return r.err; parsedFmt = true;
        fmtNodes.push(...oneSpec('pid'), ...r.nodes, ...oneSpec('END_SYS5'));
        break;
      case SF_B_O: {
        const e = S.gnuSort || parsedSort ? 'multiple sort options' : verifyShortSort(sf.text, S.forest);
        if (!e) { const k = shortSort(sf.text); if (k.err) return k.err; sortKeys.push(...k.keys); parsedSort = true; break; }
        if (parsedFmt) return 'option O is neither first format nor sort order';
        r = formatParse(sf.text);
        if (r.err) return e;
        parsedFmt = true;
        fmtNodes.push(...oneSpec('pid'), ...r.nodes, ...oneSpec('END_BSD'));
        break;
      }
      case SF_G_sort: case SF_B_m:
        if (parsedSort) return 'multiple sort options';
        r = longSort(sf.text); parsedSort = true; if (r.err) return r.err; sortKeys.push(...r.keys); break;
      default: break;
    }
  }
  S.sort = sortKeys;
  let list = fmtNodes;
  if (!S.fflags && !S.fmods && !list.length) {
    const pf = c.env && c.env.PS_FORMAT;
    if (pf) {
      if (S.threads & TF_must_use) return 'tell <procps@freelists.org> what you want (-L/-T, -m/m/H, and $PS_FORMAT)';
      const r = formatParse(pf);
      if (!r.err) { S.fmt = r.nodes; return null; }
      S.warn = `warning: $PS_FORMAT ignored. (${r.err})`;
    }
  }
  if (list.length) {
    if (S.fflags) return 'conflicting format options';
    if (S.fmods) return 'can not use output modifiers with user-defined output';
    if (S.threads & TF_must_use) return '-L/-T with H/m/-m and -o/-O/o/O is nonsense';
    S.fmt = list;
    return null;
  }
  const spec = { 0: null, [FF_Uf | FF_Ul]: null, [FF_Uf]: null, [FF_Ul]: null, [FF_Bj]: 'OL_j', [FF_Bl]: 'OL_l', [FF_Bs]: 'OL_s', [FF_Bu]: 'OL_u', [FF_Bv]: 'OL_v', [FF_LX]: 'OL_X', [FF_Lm]: 'OL_m', [FF_Fc]: 'FLASK_context' };
  if (!(S.fflags in spec)) return 'conflicting format options';
  if (spec[S.fflags] == null) return sysvList(S);
  list = oneSpec(spec[S.fflags]);
  const at = (head) => list.findIndex((n) => n.name === head);
  const addAfter = (head, nodes) => { const k = at(head); if (k < 0) return false; list.splice(k + 1, 0, ...nodes); return true; };
  const del = (head) => { const k = at(head); if (k < 0) return false; list.splice(k, 1); return true; };
  if (S.fmods & FM_j) {
    if (!addAfter('PPID', oneSpec('pgid'))) addAfter('PID', oneSpec('pgid'));
    if (!addAfter('PGID', oneSpec('sid'))) return 'lost my PGID';
  }
  if (S.fmods & FM_y) { del('F'); if (addAfter('ADDR', oneSpec('rss'))) del('ADDR'); }
  if (S.fmods & FM_c) {
    for (const h of ['%CPU', 'CPU', 'CP', 'C', 'NI']) del(h);
    if (!addAfter('PRI', oneSpec('class'))) return 'internal error: no PRI for -c option';
    del('PRI');
    if (!addAfter('CLS', oneSpec('pri'))) return 'lost my CLS';
  }
  if (S.threads & TF_U_T) { if (!addAfter('PID', oneSpec('spid')) && (S.threads & TF_must_use)) return '-T with H/-m/m but no PID for SPID to follow'; }
  if (S.threads & TF_U_L) {
    const lwp = oneSpec('lwp');
    if (!['SID', 'SESS', 'PGID', 'PGRP', 'PPID', 'PID'].some((h) => addAfter(h, lwp)) && (S.threads & TF_must_use)) return '-L with H/-m/m but no PID/PGID/SID/SESS for NLWP to follow';
    addAfter('%CPU', oneSpec('nlwp'));
  }
  if (S.fmods & FM_M) list.unshift(...oneSpec('label'));
  S.fmt = list;
  return null;
}
/** generate_sysv_list：-f、-l、-F、-j、-y、-c、-L、-T、-P、-M 組出來的欄位（從右邊往左推） */
function sysvList(S) {
  const ff = S.fflags, fm = S.fmods, th = S.threads, L = [];
  const push = (spec) => L.unshift(...oneSpec(spec));
  if ((fm & FM_y) && !(ff & FF_Ul)) return 'modifier -y without format -l makes no sense';
  if (S.preferBsd) {
    push(ff ? 'cmd' : 'args');
    push('bsdtime');
    if (!(ff & FF_Ul)) push('stat');
  } else {
    push(ff & FF_Uf ? 'cmd' : 'ucmd');
    push('time');
  }
  push('tname');
  if (ff & FF_Uf) push('stime');
  if (fm & FM_F) {
    if (!(fm & FM_P)) push('psr');
    if (!((ff & FF_Ul) && (fm & FM_y))) push('rss');
  }
  if (ff & FF_Ul) push('wchan');
  if ((fm & FM_F) || (ff & FF_Ul)) push('sz');
  if (ff & FF_Ul) push(fm & FM_y ? 'rss' : 'addr_1');
  if (fm & FM_c) { push('pri'); push('class'); } else if (ff & FF_Ul) { push('ni'); push('opri'); }
  if ((th & TF_U_L) && (ff & FF_Uf)) push('nlwp');
  if ((ff & (FF_Uf | FF_Ul)) && !(fm & FM_c)) push('c');
  if (fm & FM_P) push('psr');
  if (th & TF_U_L) push('lwp');
  if (fm & FM_j) { push('sid'); push('pgid'); }
  if (ff & (FF_Uf | FF_Ul)) push('ppid');
  if (th & TF_U_T) push('spid');
  push('pid');
  if (ff & FF_Uf) push('uid_hack');
  else if (ff & FF_Ul) push('uid');
  if (ff & FF_Ul) { push('s'); if (!(fm & FM_y)) push('f'); }
  if (fm & FM_M) push('label');
  S.fmt = L;
  return null;
}

/** select_bits_setup：簡單的選法（-a -d a x g）變成一張 16 格的表 */
function selectBits(S) {
  if (!S.simple && !S.preferBsd) { S.bits = 0xaa00; return null; }
  const v = !(S.simple & (SS_U_a | SS_U_d)) ? S.simple | SS_B_g : S.simple;
  const T = { [SS_U_a | SS_U_d]: 0x3f3f, [SS_U_a]: 0x0303, [SS_U_d]: 0x3333, 0: 0x0202, [SS_B_a]: 0x0303, [SS_B_x]: 0x2222, [SS_B_x | SS_B_a]: 0x3333,
    [SS_B_g]: 0x0a0a, [SS_B_g | SS_B_a]: 0x0f0f, [SS_B_g | SS_B_x]: 0xaaaa };
  if (v === (SS_B_g | SS_B_x | SS_B_a)) { S.all = 1; S.simple = 0; S.bits = 0; return null; }
  if (!(v in T)) return 'process selection options conflict';
  S.bits = T[v];
  return null;
}

function infoLines(c) {
  return ['BSD j    OL_j', 'BSD l    OL_l', 'BSD s    OL_s', 'BSD u    OL_u', 'BSD v    OL_v', 'SysV -f  (none)', 'SysV -fl (none)', 'SysV -j  (none)', 'SysV -l  (none)', '',
    'procps-ng version 4.0.4', 'Compiled with: glibc 2.39, gcc 13.2', '', 'header_gap=-1 lines_to_next_header=1', `screen_cols=${c.cols || 80} screen_rows=${c.rows || 24}`, '',
    'personality=0x00000000 (from "unknown")', `EUID=${c.euid} TTY=${c.ttyDev ? c.ttyDev >> 8 : 0},${c.ttyDev ? c.ttyDev & 0xff : 0} page_size=4096`, 'sizeof(proc_t)=8 sizeof(long)=8 sizeof(long)=8', 'archdefs: x86_64'];
}

// ───────────── 程式的資料（proc_t） ─────────────
const NS_INIT = { cgroup: 4026531835, ipc: 4026531839, mnt: 4026531841, net: 4026531840, pid: 4026531836, time: 4026531834, user: 4026531837, uts: 4026531838 };
/** 有自己的 mount namespace（unit 裡 ProtectSystem / PrivateTmp）與 UTS namespace（ProtectHostname=yes）的服務 */
const OWN_MNT = new Set(['resolved', 'timesyncd', 'logind', 'polkitd', 'udevd', 'mm', 'udisksd']);
const OWN_UTS = new Set(['journald', 'logind', 'resolved', 'timesyncd', 'udevd']);
/** oom_score_adj：unit 的 OOMScoreAdjust= 或程式自己設的 */
const OOM_ADJ = { udevd: -1000, journald: -250, dbus: -900, multipathd: -1000, containerd: -999, dockerd: -500, snapd: -900, usystemd: 100, sdpam: 100 };
/** AppArmor 預設是 enforce 的程式（/proc/PID/attr/current） */
const AA = { rsyslogd: 'rsyslogd (enforce)', tcpdump: 'tcpdump (enforce)' };
/** 訊號遮罩（/proc/PID/status 的 SigBlk / SigIgn / SigCgt） */
const bits = (sigs) => sigs.reduce((a, s) => a | (1n << BigInt(s - 1)), 0n).toString(16).padStart(16, '0');
const PS_CAUGHT = bits([1, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 17, 21, 24, 25, 26, 29, 30, 31]); // ps 自己的 signal_handler
const SIGS = {
  bash: { b: bits([17]), i: bits([3, 15, 20, 21, 22]), c: '000000004b813efb' },
  systemd: { b: '7be3c0fe28014a03', i: bits([13]), c: '00000001000004ec' },
  sudo: { b: '0000000000000000', i: '0000000000000000', c: bits([1, 2, 3, 10, 12, 13, 14, 15, 17, 18, 20, 28]) },
  daemon: { b: '0000000000000000', i: bits([13]), c: bits([1, 2, 15, 17]) },
};
const ZERO16 = '0000000000000000';
/** 執行檔的路徑：指令的第一個字（-bash 的 - 是登入 shell 的記號） */
const EXE = { bash: '/usr/bin/bash', ps: '/usr/bin/ps', sudo: '/usr/bin/sudo', grep: '/usr/bin/grep', head: '/usr/bin/head', tail: '/usr/bin/tail', sort: '/usr/bin/sort', wc: '/usr/bin/wc', less: '/usr/bin/less', awk: '/usr/bin/mawk', w: '/usr/bin/w', ssh: '/usr/bin/ssh', ftp: '/usr/bin/tnftp', telnet: '/usr/bin/inetutils-telnet', systemd: '/usr/lib/systemd/systemd', login: '/usr/bin/login', agetty: '/usr/sbin/agetty', 'dbus-daemon': '/usr/bin/dbus-daemon',
  sshd: '/usr/sbin/sshd', '(sd-pam)': '/usr/lib/systemd/systemd', qmgr: '/usr/lib/postfix/sbin/qmgr', pickup: '/usr/lib/postfix/sbin/pickup', 'smbd-notifyd': '/usr/sbin/smbd', 'smbd-cleanupd': '/usr/sbin/smbd',
  'unattended-upgr': '/usr/bin/python3.12', who: '/usr/bin/who', users: '/usr/bin/users', uptime: '/usr/bin/uptime', free: '/usr/bin/free', 'docker-proxy': '/usr/bin/docker-proxy' };
/** /proc/PID/exe 是 readlink 出來的真正的檔案：merged /usr（/sbin → usr/sbin）、/sbin/init 連到 systemd、python3 連到 python3.12 */
function exeOf(p) {
  if (p.pid === 1) return '/usr/lib/systemd/systemd';
  const cmd = String(p.cmd || ''), first = cmd.split(' ')[0];
  const canon = (x) => x.replace(/^\/(s?bin|lib)\//, '/usr/$1/').replace(/\/python3$/, '/python3.12');
  if (first.startsWith('/')) return canon(first);
  if (EXE[p.comm]) return EXE[p.comm];
  const m = cmd.match(new RegExp(`(/[\\w./-]*/${p.comm.replace(/[^\w-]/g, '')})(?=\\s|$)`));
  if (m) return canon(m[1]);
  return p.unit && p.unit.endsWith('.service') && !p.unit.startsWith('user@') ? `/usr/sbin/${p.comm}` : `/usr/bin/${p.comm}`;
}

/** 一個程式（或一條執行緒）的所有欄位。th：第幾條執行緒（null 是整個程式） */
function makeRecs(c) {
  const t = c.tab, out = [], ns = { next: 4026532161 };
  const ctrNs = new Map();
  const nsOf = (p) => {
    const n = { ...NS_INIT };
    if (p.ctr) {
      if (!ctrNs.has(p.ctr)) { const m = {}; for (const k of ['mnt', 'uts', 'ipc', 'pid', 'net', 'cgroup']) m[k] = ns.next++; ctrNs.set(p.ctr, m); }
      Object.assign(n, ctrNs.get(p.ctr));
    } else {
      if (OWN_MNT.has(p.key)) n.mnt = ns.next++;
      if (OWN_UTS.has(p.key)) n.uts = ns.next++;
    }
    return n;
  };
  const total = (c.mem.MemTotal + c.mem.SwapTotal) / PAGE_KB;
  const nowTics = Math.floor(t.up * HZ);
  for (const p of t.list) {
    const k = p.kthread, gid = k ? 0 : c.acct.gidOfUid(p.uid), rgid = p.ruid !== p.uid ? c.acct.gidOfUid(p.ruid) : gid;
    // 啟動的時間是 task 建立的時候：PID 1 是核心最早建的（之後才 exec systemd），跟 kthreadd 一樣是開機的那一刻
    const start = p.pid === 1 ? 0 : Math.min(nowTics, Math.floor(p.t * HZ));
    const tics = Math.floor((p.cpu || 0) * HZ + 1e-9);
    const prio = p.cls === 1 || p.cls === 2 ? -1 - p.rt : 20 + p.nice;
    const own = c.euid === 0 || (p.uid === c.euid && p.ruid === c.euid);
    const nsAll = k ? { ...NS_INIT } : nsOf(p); // 每個程式都照開機的順序編號（看不到的也要占號碼）
    const sess = p.unit && /^session-(\d+)\.scope$/.exec(p.unit), user = p.unit && /^user@(\d+)\.service$/.exec(p.unit);
    const slice = k ? '-' : p.unit === 'init.scope' ? '-.slice' : sess || user ? `user-${p.uid === 0 && p.ruid === 0 && sess ? 1000 : sess ? (p.ruid || 1000) : user[1]}.slice` : 'system.slice';
    const cg = k ? '-' : p.unit === 'init.scope' ? '0::/init.scope' : sess ? `0::/user.slice/user-1000.slice/${p.unit}` : user ? `0::/user.slice/user-${user[1]}.slice/${p.unit}/init.scope` : `0::/system.slice/${p.unit}`;
    const adj = p.ctr ? 0 : OOM_ADJ[p.key] ?? 0;
    const badness = p.pid === 1 || k || adj === -1000 ? null : p.rss / PAGE_KB + Math.ceil(p.vsz / 2048) / 4 + (adj * total) / 1000;
    const sigs = k ? { b: ZERO16, i: 'ffffffffffffffff', c: ZERO16 } : p.comm === 'ps' ? { b: ZERO16, i: ZERO16, c: PS_CAUGHT } : SIGS[p.comm === 'bash' ? 'bash' : p.comm === 'sudo' ? 'sudo' : p.pid === 1 ? 'systemd' : 'daemon'];
    const exe = k ? '-' : exeOf(p);
    const h = (p.pid * 2654435761) >>> 0;
    const trs = k ? 0 : p.comm === 'bash' ? 1028 : p.comm === 'ps' ? 84 : 4 * Math.max(5, Math.round((p.vsz * 0.012 + (h % 97)) / 4));
    const rec = {
      p, tid: p.pid, tgid: p.pid, ppid: p.ppid, pgrp: p.pgid, sid: p.sid, tpgid: p.tpgid, tty: p.tty, ttyDev: ttyDevOf(p.tty),
      euid: p.uid, ruid: p.ruid, suid: p.uid, fuid: p.uid, egid: gid, rgid, sgid: gid, fgid: gid,
      state: p.st, nice: p.nice, cls: p.cls, rtprio: p.rt, prio, nlwp: p.nlwp, flags: p.f, tics, start, vsz: p.vsz, rss: p.rss, locked: p.locked ? p.rss : 0,
      comm: p.comm, cmdline: k ? `[${p.comm}]` : p.cmd || `[${p.comm}]`, wchan: !own || p.run ? '-' : p.wc || '-', psr: p.psr,
      minflt: p.minflt, majflt: p.majflt, own, exe: own ? exe : '-',
      unit: k ? '-' : sess ? p.unit : user ? `user@${user[1]}.service` : p.unit || '-', uunit: user ? 'init.scope' : '-', slice, sess: sess ? sess[1] : '-',
      seat: sess && sess[1] === '1' ? 'seat0' : '-', ouid: sess || user ? String(sess ? 1000 : user[1]) : '-', machine: '-', cgroup: cg,
      label: p.ctr ? 'docker-default (enforce)' : AA[p.comm] || 'unconfined',
      oom: badness == null ? 0 : Math.max(0, Math.floor(((1000 + (badness * 1000) / total) * 2) / 3)), oomadj: adj,
      ns: own ? nsAll : null, sig: { p: ZERO16, ...sigs },
      luid: sess ? 1000 : -1, trs, drs: Math.max(0, p.vsz - trs), size: k ? 0 : Math.round(p.vsz * 0.08 / 4) * 4 + 132,
      pss: own ? Math.round(p.rss * 0.58) : 0, uss: own ? Math.round(p.rss * 0.36) : 0,
      io: own && !k ? ioOf(p, h) : null, env: own ? envOf(p, c) : '-', agid: k ? -1 : p.unit && p.unit.startsWith('session') ? 2 + (h % 40) : -1,
    };
    rec.supgid = groupsOf(rec, c);
    if (k && c.euid === 0) rec.wchan = p.run ? '-' : p.kthread.wc || '-';
    out.push(rec);
  }
  return out;
}
const ttyDevOf = (t) => { if (!t) return 0; let m = /^tty(\d+)$/.exec(t); if (m) return (4 << 8) | +m[1]; m = /^pts\/(\d+)$/.exec(t); if (m) return (136 << 8) | +m[1]; return 0; };
function ioOf(p, h) {
  const age = Math.max(1, p.tab ? 0 : 1);
  const r = Math.round(p.rss * 1024 * (1.5 + (h % 17) / 10)) + (p.cpu || 0) * 9e5 * age, w = Math.round((p.cpu || 0) * 3e5 + (h % 5000));
  return { rchar: Math.round(r), wchar: w, syscr: Math.round(r / 3800), syscw: Math.round(w / 900) + 1, rbytes: (h % 7) * 4096 * 8, wbytes: (h % 3) * 4096, cwbytes: 0 };
}
function envOf(p, c) {
  if (p.kthread) return '-';
  if (p.pid === 1) return `HOME=/ init=/sbin/init NETWORK_SKIP_ENSLAVED= TERM=linux BOOT_IMAGE=/vmlinuz-${c.kernel || '6.8.0-45-generic'} drop_caps= PATH=/sbin:/usr/sbin:/bin:/usr/bin PWD=/ rootmnt=/root`;
  if (p.tty && c.environ) return c.environ;
  if (p.unit && p.unit.endsWith('.service') && !p.unit.startsWith('user@')) {
    const id = ((p.pid * 2246822519) >>> 0).toString(16).padStart(8, '0');
    return `LANG=C.UTF-8 PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin INVOCATION_ID=${id}${id.split('').reverse().join('')}${(id + id).slice(3, 19)} JOURNAL_STREAM=8:${7000 + (p.pid % 9000)} SYSTEMD_EXEC_PID=${p.pid}`;
  }
  return '-';
}
/** 補充群組（/proc/PID/status 的 Groups：核心排好序） */
function groupsOf(r, c) {
  if (r.p.kthread) return [];
  if (r.euid === 0) return r.ruid === 0 && r.p.comm !== 'sudo' ? [] : r.p.comm === 'sudo' && r.ruid !== 0 ? c.acct.groupsOf(r.ruid) : [0];
  return c.acct.groupsOf(r.euid);
}
/** 執行緒：TID 接在 pid 後面，CPU 時間分給每一條（主執行緒做大部分的事） */
function threadRecs(rec) {
  const p = rec.p;
  if (rec.nlwp <= 1) return [rec];
  const n = rec.nlwp, main = Math.floor(rec.tics * 0.55), rest = rec.tics - main;
  return p.thr.map((th, i) => ({
    ...rec, tid: th.tid, comm: th.comm, tics: i === 0 ? main : Math.floor(rest / (n - 1)) + (i === 1 ? rest % (n - 1) : 0), start: rec.start + (i ? 1 + i : 0),
    wchan: i === 0 || rec.wchan === '-' ? rec.wchan : 'futex_wait_queue', minflt: i === 0 ? rec.minflt : Math.round(rec.minflt / (n * 4)), majflt: i === 0 ? rec.majflt : 0,
    psr: (rec.psr + i) % 64, thread: i,
  }));
}

// ───────────── 選程式 ─────────────
function wanted(S, r, c) {
  let acc = true;
  const sel = () => {
    if (S.all) return true;
    if (S.simple || !S.sel.length) {
      const idx = (r.euid === c.euid ? 1 : 0) | (r.sid === r.tgid ? 2 : 0) | (!r.ttyDev ? 4 : 0) | (r.ttyDev === (c.ttyDev || -1) ? 8 : 0);
      if (S.bits & (1 << idx)) return true;
    }
    for (const s of S.sel) {
      const v = { ruid: r.ruid, euid: r.euid, rgid: r.rgid, egid: r.egid, pgrp: r.pgrp, pid: r.tgid, quick: r.tgid, ppid: r.ppid, tty: r.ttyDev, sess: r.sid }[s.type];
      if (s.type === 'comm') { if (s.items.some((x) => (r.comm.length === 15 && x.length >= 15 ? r.comm === x.slice(0, 15) : r.comm === x))) return true; continue; }
      if (s.items.some((x) => (x >>> 0) === (v >>> 0))) return true;
    }
    return false;
  };
  acc = sel();
  if (S.running && !(r.state === 'R' || r.state === 'D')) acc = false;
  return S.negate ? !acc : acc;
}

// ───────────── 每一欄怎麼印（pr_*） ─────────────
const pad2 = (n) => String(n).padStart(2, '0');
function prFns(S, c) {
  const wall = (r) => (c.bootSec + Math.floor(r.start / HZ)) * 1000;
  const elapsed = (r) => Math.max(0, (Math.floor(c.tab.up * HZ) - r.start) / HZ);
  const pcpuOf = (r) => { const j = Math.floor(elapsed(r) * HZ); return j ? Math.floor((r.tics * 1000) / j) : 0; };
  const time = (secs) => { let t = Math.floor(secs); const ss = t % 60; t = Math.floor(t / 60); const mm = t % 60; t = Math.floor(t / 60); const hh = t % 24, dd = Math.floor(t / 24); return `${dd ? dd + '-' : ''}${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`; };
  const name = (n, u) => {
    // do_pr_name：放不下就切掉最後一個字換成 +
    if (S.userNum) return String(u >>> 0);
    if (n.length <= S.maxR) return n;
    if (S.maxR >= 1) return n.slice(0, S.maxR - 1) + '+';
    return String(u >>> 0);
  };
  const forest = () => {
    if (!S.prefix) return '';
    let o = '', room = Math.min(S.maxR, OUTBUF - 1);
    for (const ch of S.prefix) {
      if (S.forest === 'u') { if (room < 2) break; o += '  '; room -= 2; continue; }
      if (room < 4) break;
      o += ch === ' ' ? '    ' : ch === '|' ? ' |  ' : ' \\_ ';
      room -= 4;
    }
    return o;
  };
  const esc = (s, room) => { let o = ''; for (const ch of String(s)) { if (o.length >= room) break; o += ch < ' ' || ch === '\x7f' ? '?' : ch; } return o; };
  const cmdish = (txt, r) => { const f = forest(), room = S.maxR - f.length; let o = f + esc(txt, room); if (S.bsdE && room - (o.length - f.length) > 1 && r.env !== '-') o += ' ' + esc(r.env, S.maxR - o.length - 1); return o; };
  const sig = (hex) => {
    if (S.signames) { const n = signame(hex, S.maxR); if (n) return n; }
    const len = hex.length;
    if (S.wideSig) return len > 8 ? hex : '00000000' + hex;
    if (len - hex.match(/^0*/)[0].length > 8) return '<' + hex.slice(len - 8);
    return hex.slice(len - 8);
  };
  const ns = (k) => (r) => (r.ns ? String(r.ns[k]) : '-');
  const gname = (g) => c.acct.group(g) ?? String(g);
  const uname = (u) => c.acct.name(u) ?? String(u >>> 0);
  return {
    nop: () => '-',
    pcpu: (r) => { const v = pcpuOf(r); return v > 999 ? String(Math.floor(v / 10)) : `${Math.floor(v / 10)}.${v % 10}`; },
    c: (r) => String(Math.min(99, Math.floor(pcpuOf(r) / 10))).padStart(2),
    cp: (r) => String(Math.min(999, pcpuOf(r))).padStart(3),
    pmem: (r) => { const v = Math.min(999, Math.floor((r.rss * 1000) / c.mem.MemTotal)); return `${String(Math.floor(v / 10)).padStart(2)}.${v % 10}`; },
    utilization: (r) => { const e = elapsed(r) * HZ; let v = e > 0 ? (r.tics * 100) / e : 0; if (v > 99) v = 99.999; return v.toFixed(3); },
    utilization_c: (r) => { const e = elapsed(r) * HZ; let v = e > 0 ? (r.tics * 100) / e : 0; if (v > 99) v = 99.999; return v.toFixed(3); },
    args: (r) => cmdish(S.bsdC ? r.comm : r.cmdline, r),
    comm: (r) => cmdish(S.unixF ? r.cmdline : r.comm, r),
    fname: (r) => { const f = forest(); return f + esc(r.comm, Math.min(8, S.maxR - f.length)); },
    cgname: (r) => esc(r.cgroup, S.maxR), cgroup: (r) => esc(r.cgroup, S.maxR),
    etime: (r) => { let t = Math.floor(elapsed(r)); const ss = t % 60; t = Math.floor(t / 60); const mm = t % 60; t = Math.floor(t / 60); const hh = t % 24, dd = Math.floor(t / 24); return `${dd ? dd + '-' : ''}${dd || hh ? pad2(hh) + ':' : ''}${pad2(mm)}:${pad2(ss)}`; },
    etimes: (r) => String(Math.floor(elapsed(r))),
    pgid: (r) => String(r.pgrp >>> 0), ppid: (r) => String(r.ppid >>> 0),
    time: (r) => time(r.tics / HZ), times: (r) => String(Math.floor(r.tics / HZ)),
    bsdtime: (r) => { const u = Math.floor(r.tics / HZ); return `${String(Math.floor(u / 60)).padStart(3)}:${pad2(u % 60)}`; },
    vsz: (r) => String(r.vsz), rss: (r) => String(r.rss), sz: (r) => String(Math.floor(r.vsz / PAGE_KB)), size: (r) => String(r.vsz * 1024), swapable: (r) => String(r.size),
    trs: (r) => String(r.vsz ? r.trs : 0), tsiz: (r) => String(r.vsz ? r.trs : 0), drs: (r) => String(r.vsz ? r.drs : 0), dsiz: (r) => String(r.vsz ? r.drs : 0),
    priority: (r) => String(r.prio), opri: (r) => String(60 + r.prio), pri: (r) => String(39 - r.prio), pri_api: (r) => String(-1 - r.prio),
    pri_foo: (r) => String(r.prio - 20), pri_bar: (r) => String(r.prio + 1), pri_baz: (r) => String(r.prio + 100),
    nice: (r) => (r.cls !== 0 && r.cls !== 3 && r.cls !== -1 ? '-' : String(r.nice)),
    oom: (r) => String(r.oom), oom_adj: (r) => String(r.oomadj),
    class: (r) => ['TS', 'FF', 'RR', 'B', 'ISO', 'IDL', 'DLN'][r.cls] || '?',
    rtprio: (r) => (r.cls === 0 || r.cls === -1 ? '-' : String(r.rtprio)), sched: (r) => String(r.cls),
    wchan: (r) => r.wchan.slice(0, S.maxR),
    tty4: (r) => (r.tty ? r.tty.replace(/^tty|^pts\//, '') : '?'), tty8: (r) => r.tty || '?',
    stat: (r) => `${r.state}${r.nice < 0 ? '<' : r.nice > 0 ? 'N' : ''}${r.locked ? 'L' : ''}${r.sid === r.tgid ? 's' : ''}${r.nlwp > 1 ? 'l' : ''}${r.pgrp === r.tpgid ? '+' : ''}`,
    s: (r) => r.state, flag: (r) => (r.flags & 7).toString(8),
    stackp: () => '0000000000000000', esp: () => '0000000000000000', eip: () => '0000000000000000',
    bsdstart: (r) => { const ms = wall(r), ago = (c.now - ms) / 1000; return ago > 86400 ? strftime('%b %e', ms, c.zone) : strftime(' %H:%M', ms, c.zone); },
    start: (r) => { const ms = wall(r); return ms / 1000 + 86400 > c.now / 1000 ? strftime('%H:%M:%S', ms, c.zone) : '  ' + strftime('%b %d', ms, c.zone); },
    lstart: (r) => strftime(S.lstartFmt ?? '%a %b %e %H:%M:%S %Y', wall(r), c.zone),
    stime: (r) => {
      const ms = wall(r), y = (x) => strftime('%Y', x, c.zone), d = (x) => strftime('%j', x, c.zone);
      return strftime(y(ms) !== y(c.now) ? '%Y' : d(ms) !== d(c.now) ? '%b%d' : '%H:%M', ms, c.zone);
    },
    minflt: (r) => String(r.minflt), majflt: (r) => String(r.majflt),
    lim: () => 'xx', psr: (r) => String(r.psr), numa: () => '0', sgi_p: (r) => (r.state === 'R' ? String(r.psr) : '*'),
    pss: (r) => String(r.pss), uss: (r) => String(r.uss),
    tsig: (r) => sig(r.sig.p), sig: (r) => sig(r.sig.p), sigmask: (r) => sig(r.sig.b), sigignore: (r) => sig(r.sig.i), sigcatch: (r) => sig(r.sig.c),
    egid: (r) => String(r.egid), rgid: (r) => String(r.rgid), sgid: (r) => String(r.sgid), fgid: (r) => String(r.fgid),
    euid: (r) => String(r.euid), ruid: (r) => String(r.ruid), suid: (r) => String(r.suid), fuid: (r) => String(r.fuid),
    luid: (r) => (r.luid === -1 ? '-' : String(r.luid)),
    euser: (r) => name(uname(r.euid), r.euid), ruser: (r) => name(uname(r.ruid), r.ruid), suser: (r) => name(uname(r.suid), r.suid), fuser: (r) => name(uname(r.fuid), r.fuid),
    egroup: (r) => name(gname(r.egid), r.egid), rgroup: (r) => name(gname(r.rgid), r.rgid), sgroup: (r) => name(gname(r.sgid), r.sgid), fgroup: (r) => name(gname(r.fgid), r.fgid),
    rbytes: (r) => String(r.io ? r.io.rbytes : 0), rchars: (r) => String(r.io ? r.io.rchar : 0), rops: (r) => String(r.io ? r.io.syscr : 0),
    wbytes: (r) => String(r.io ? r.io.wbytes : 0), wcbytes: (r) => String(r.io ? r.io.cwbytes : 0), wchars: (r) => String(r.io ? r.io.wchar : 0), wops: (r) => String(r.io ? r.io.syscw : 0),
    procs: (r) => String(r.tgid), tasks: (r) => String(r.tid), nlwp: (r) => String(r.nlwp), sess: (r) => String(r.sid), tpgid: (r) => String(r.tpgid),
    supgid: (r) => esc(r.supgid.length ? r.supgid.join(',') : '-', S.maxR), supgrp: (r) => esc(r.supgid.length ? r.supgid.map(gname).join(',') : '-', S.maxR),
    exe: (r) => esc(r.exe, S.maxR),
    sd_unit: (r) => r.unit, sd_session: (r) => r.sess, sd_ouid: (r) => r.ouid, sd_machine: (r) => r.machine, sd_uunit: (r) => r.uunit, sd_seat: (r) => r.seat, sd_slice: (r) => r.slice,
    cgroupns: ns('cgroup'), ipcns: ns('ipc'), mntns: ns('mnt'), netns: ns('net'), pidns: ns('pid'), timens: ns('time'), userns: ns('user'), utsns: ns('uts'),
    lxcname: () => '-', context: (r) => r.label, agid: (r) => String(r.agid), agnice: () => '0',
    t_left: () => 'tty7', t_left2: () => 'tty7', t_right: () => '999-23:59:59', t_right2: () => '999-23:59:59', t_unlimited: () => '[123456789-12345] <defunct>', t_unlimited2: () => 'unlimited',
  };
}

/** --signames：訊號的名字。4.0.4 拿十進位去讀 /proc 裡十六進位的遮罩（4.0.5 才修好，issue #341），讀到的數字跟真的遮罩不一樣：照樣做 */
const SIGABBREV = [null, 'HUP', 'INT', 'QUIT', 'ILL', 'TRAP', 'ABRT', 'BUS', 'FPE', 'KILL', 'USR1', 'SEGV', 'USR2', 'PIPE', 'ALRM', 'TERM', 'STKFLT', 'CHLD', 'CONT', 'STOP', 'TSTP', 'TTIN', 'TTOU', 'URG', 'XCPU', 'XFSZ', 'VTALRM', 'PROF', 'WINCH', 'POLL', 'PWR', 'SYS'];
const sigAbbrev = (i) => (i < 32 ? SIGABBREV[i] : i < 34 ? `LIBC+${pad2(i - 32)}` : i === 34 ? 'RTMIN' : i === 64 ? 'RTMAX' : `RTMIN+${pad2(i - 34)}`);
function signame(hex, room) {
  const m = /^\s*\+?(\d+)/.exec(hex);
  if (!m) return null;
  let mask = BigInt(m[1]);
  if (mask > 0xffffffffffffffffn) mask = 0xffffffffffffffffn;
  let o = '', len = room;
  for (let i = 1; i < 65; i++) {
    if (!(mask & (1n << BigInt(i - 1)))) continue;
    const n = sigAbbrev(i);
    if (n.length + 1 >= len) { o += '+'; break; }
    const piece = (o ? ',' : '') + n;
    o += piece;
    len -= piece.length;
  }
  return o || '-';
}

/** 排序用的值（sr） */
function sortVal(sr, r, c) {
  switch (sr) {
    case 'UTILIZATION': case 'UTILIZATION_C': { const e = Math.floor(c.tab.up * HZ) - r.start; return e > 0 ? (r.tics * 100) / e : 0; }
    case 'VM_RSS': case 'MEM_RES_PGS': return r.rss;
    case 'VM_SIZE': case 'VSIZE_BYTES': return r.vsz;
    case 'CMDLINE': return r.cmdline; case 'CMD': return r.comm;
    case 'TIME_ALL': case 'TICS_ALL': case 'TICS_USER': case 'TICS_USER_C': return r.tics;
    case 'TICS_BEGAN': case 'TIME_ELAPSED': return sr === 'TIME_ELAPSED' ? -r.start : r.start;
    case 'ID_PID': return r.tid; case 'ID_TGID': return r.tgid; case 'ID_PPID': return r.ppid; case 'ID_PGRP': return r.pgrp; case 'ID_SESSION': return r.sid; case 'ID_TPGID': return r.tpgid;
    case 'ID_EUID': case 'ID_FUID': case 'ID_SUID': return r.euid; case 'ID_RUID': return r.ruid;
    case 'ID_EUSER': case 'ID_FUSER': case 'ID_SUSER': return c.acct.name(r.euid) ?? String(r.euid); case 'ID_RUSER': return c.acct.name(r.ruid) ?? String(r.ruid);
    case 'ID_EGID': case 'ID_FGID': case 'ID_SGID': return r.egid; case 'ID_RGID': return r.rgid;
    case 'ID_EGROUP': case 'ID_FGROUP': case 'ID_SGROUP': case 'ID_RGROUP': return c.acct.group(r.egid) ?? String(r.egid);
    case 'TTY_NAME': return r.tty || '?'; case 'TTY': return r.ttyDev;
    case 'STATE': return r.state; case 'NICE': return r.nice; case 'PRIORITY': return r.prio; case 'PRIORITY_RT': return r.rtprio; case 'SCHED_CLASS': return r.cls;
    case 'NLWP': return r.nlwp; case 'FLAGS': return r.flags; case 'PROCESSOR': return r.psr; case 'WCHAN_NAME': return r.wchan;
    case 'FLT_MAJ': return r.majflt; case 'FLT_MIN': return r.minflt; case 'OOM_SCORE': return r.oom; case 'OOM_ADJ': return r.oomadj;
    case 'SD_UNIT': return r.unit; case 'SD_SLICE': return r.slice; case 'SD_SESS': return r.sess; case 'CGROUP': case 'CGNAME': return r.cgroup;
    case 'ADDR_CODE_END': case 'VM_EXE': return r.trs; case 'VM_DATA': return r.size;
    case 'AUTOGRP_ID': return r.agid; case 'ID_LOGIN': return r.luid; case 'EXE': return r.exe; case 'LXCNAME': return '-';
    case 'SIGPENDING': case 'SIGNALS': return r.sig.p; case 'SIGBLOCKED': return r.sig.b; case 'SIGIGNORE': return r.sig.i; case 'SIGCATCH': return r.sig.c;
    case 'NS_CGROUP': case 'NS_IPC': case 'NS_MNT': case 'NS_NET': case 'NS_PID': case 'NS_TIME': case 'NS_USER': case 'NS_UTS': return r.ns ? r.ns[sr.slice(3).toLowerCase()] : 0;
    case 'SD_MACH': return r.machine; case 'SD_OUID': return r.ouid; case 'SD_SEAT': return r.seat; case 'SD_UUNIT': return r.uunit;
    case 'SMAP_PSS': return r.pss; case 'SMAP_PRV_TOTAL': return r.uss; case 'VM_RSS_LOCKED': return r.locked;
    case 'IO_READ_BYTES': return r.io ? r.io.rbytes : 0; case 'IO_READ_CHARS': return r.io ? r.io.rchar : 0; case 'IO_READ_OPS': return r.io ? r.io.syscr : 0;
    case 'IO_WRITE_BYTES': return r.io ? r.io.wbytes : 0; case 'IO_WRITE_CBYTES': return 0; case 'IO_WRITE_CHARS': return r.io ? r.io.wchar : 0; case 'IO_WRITE_OPS': return r.io ? r.io.syscw : 0;
    case 'SUPGIDS': return r.supgid.join(','); case 'SUPGROUPS': return r.supgid.map((g) => c.acct.group(g) ?? String(g)).join(',');
    default: return 0; // noop、位址、rlimit 這些：全部一樣，排了也不會動
  }
}

// ───────────── 印出來 ─────────────
function runPs(S, c) {
  const err = S.warn ? [S.warn] : [];
  c.bootSec = Math.floor(c.now / 1000 - c.tab.up);
  const base = makeRecs(c).sort((a, b) => a.tgid - b.tgid), pr = prFns(S, c); // 照 /proc 的目錄順序（pid 由小到大）
  // check_header_width：固定寬度的欄位加起來比畫面寬的話，當作有好幾倍寬（一行換成好幾行）
  const fmt = S.fmt.map((f) => ({ ...f, fn: f.aix ? null : pr[f.pr] || pr.nop }));
  let totalW = 0, wasNormal = 0, sigs = 0;
  fmt.forEach((f, i) => {
    const last = i === fmt.length - 1;
    if (f.aix) { totalW += f.width; wasNormal = 0; return; }
    if (f.just === 'G') { sigs++; totalW += f.width + wasNormal; wasNormal = 1; return; }
    totalW += (f.just === 'U' ? (last ? 3 : f.width) : f.width) + wasNormal;
    wasNormal = 1;
  });
  let k = 0, active;
  for (;;) { k++; active = S.cols * k; if (active >= totalW || S.cols * k >= OUTBUF / 2) break; }
  S.wideSig = totalW + sigs * 7 <= active;
  S.active = active;
  // m、-m：程式那一列印只有程式才有的欄位，執行緒那一列印只有執行緒才有的
  const both = S.threads & TF_show_both;
  const procFmt = both ? fmt.map((f) => (f.pf === 'TO' ? { ...f, fn: pr.nop } : f)) : fmt;
  const taskFmt = both ? fmt.map((f) => (f.pf === 'PO' ? { ...f, fn: pr.nop } : f)) : fmt;

  // 標題：--no-headers 不印；每一欄的標題都是空的（-o pid= …）也不印
  let toNext = S.header === HEAD_NONE || !fmt.some((f) => f.name && !f.aix) ? -1 : 1;
  const gap = S.header === HEAD_MULTI ? S.rows - 1 : -1;
  const out = [];
  const show = (r, list) => {
    if (r) { toNext -= 1; if (toNext === 0) { toNext = gap; out.push(line(null, list)); } }
    out.push(line(r, list));
  };
  const line = (r, list) => {
    let correct = 0, actual = 0, dospace = 0, s = '';
    for (let i = 0; i < list.length; i++) {
      const f = list[i], last = i === list.length - 1;
      let legit = 0, tmpspace = 0, maxR;
      if (!last) maxR = f.width;
      else { tmpspace = correct - actual; if (tmpspace < 1) { tmpspace = dospace; maxR = active - actual - tmpspace; } else maxR = active - Math.max(correct, actual); }
      S.maxR = Math.max(0, Math.min(OUTBUF - 1, maxR));
      let text = r && f.fn ? f.fn(r) : f.name;
      let leftpad = 0;
      switch (f.just) {
        case 'R': leftpad = Math.max(0, f.width - text.length); break;
        case 'G': if (S.wideSig) { leftpad = Math.max(0, 16 - text.length); legit = 7; } else leftpad = Math.max(0, 9 - text.length); break;
        case 'S': leftpad = S.userNum ? Math.max(0, f.width - text.length) : 0; break;
        case 'W': if (S.wcNum) leftpad = Math.max(0, f.width - text.length); else if (active - actual - tmpspace < 1) text = text.slice(0, 1); break;
        case 'U': if (active - actual - tmpspace < 1) text = text.slice(0, 1); break;
        default: break;
      }
      let space = correct - actual + leftpad;
      if (space < 1) space = dospace;
      if (space > 144) space = 144;
      s += ' '.repeat(space) + text;
      if (last) break;
      actual += space + text.length;
      correct += f.width + legit;
      const nx = list[i + 1];
      if (!f.aix && !nx.aix) { correct++; dospace = 1; } else dospace = 0;
    }
    return s;
  };

  // 讀程式：一般是每個程式一列；-L -T H 是每條執行緒一列；m -m 是程式一列再接它的每條執行緒
  const tasks = S.threads & (TF_loose_tasks | TF_show_task);
  let recs = tasks ? base.flatMap(threadRecs) : base;
  const quick = S.sel.find((x) => x.type === 'quick');
  if (quick) recs = recs.filter((r) => quick.items.includes(r.tgid));
  const pick = (r) => wanted(S, r, c);
  if (S.forest || S.sort.length) {
    let rows = recs.filter(pick);
    // 樹狀：先照 PPID 再照啟動時間排（沒有指定排序的話）；自己指定的排在最前面
    const keys = [...S.sort];
    if (S.forest) { if (!keys.length) keys.push({ sr: 'ID_PPID', rev: false }); keys.push({ sr: 'TICS_BEGAN', rev: false }); }
    for (let i = keys.length - 1; i >= 0; i--) {
      const { sr, rev } = keys[i];
      rows = rows.map((r, j) => ({ r, j, v: sortVal(sr, r, c) })).sort((a, b) => {
        let d = sr === 'TTY_NAME' ? verscmp(a.v, b.v) : typeof a.v === 'string' ? (a.v < b.v ? -1 : a.v > b.v ? 1 : 0) : a.v - b.v;
        if (rev) d = -d;
        return d || a.j - b.j;
      }).map((x) => x.r);
    }
    if (S.forest) forestShow(rows, S, (r) => show(r, procFmt));
    else for (const r of rows) show(r, procFmt);
  } else if ((S.threads & (TF_show_proc | TF_show_task)) === (TF_show_proc | TF_show_task)) {
    // m / -m：每個程式先印主執行緒（當作程式那一列），再印它所有的執行緒
    const all = base.flatMap(threadRecs);
    for (let i = 0; i < all.length; i++) {
      const r = all[i];
      if (r.thread || !pick(r)) continue;
      show(r, procFmt);
      for (let j = i; j < all.length && all[j].tgid === r.tgid; j++) show(all[j], taskFmt);
    }
  } else {
    for (const r of recs) if (pick(r)) show(r, procFmt);
  }
  // 一個也沒有：只印標題，結束狀態 1
  if (!out.length) { if (toNext === 1) out.push(line(null, procFmt)); return { out, err, code: 1 }; }
  // 輸出到終端機、有一行剛好用完整個寬度：最後一欄被切掉了（給終端機的提示用）
  const cut = S.cols < OUTBUF && out.some((l) => l.length >= active) ? S.cols : 0;
  return { out, err, code: 0, cut };
}

/** strverscmp 的簡化：一段一段比，數字照大小 */
function verscmp(a, b) {
  const x = a.match(/\d+|\D+/g) || [], y = b.match(/\d+|\D+/g) || [];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    const nx = /^\d/.test(x[i]), ny = /^\d/.test(y[i]);
    if (nx && ny) return +x[i] - +y[i] || (x[i] < y[i] ? -1 : 1);
    return x[i] < y[i] ? -1 : 1;
  }
  return x.length - y.length;
}

/** show_forest：從最後面往前找沒有父程式（在這次選到的裡面）的當樹根；PID 1 的子程式照 ADOPTED 印在同一層 */
function forestShow(rows, S, emit) {
  const n = rows.length, prefix = [];
  const tree = (self, level, sib) => {
    if (level) prefix[level - 1] = sib ? '+' : 'L';
    prefix.length = level;
    S.prefix = prefix.join('');
    emit(rows[self]);
    let i = rows.findIndex((r) => r.ppid === rows[self].tgid);
    if (i < 0) return;
    if (level) prefix[level - 1] = sib ? '|' : ' ';
    prefix.length = level;
    for (;;) {
      if (i >= n) break;
      const me = rows[self].tgid, more = i + 1 < n && rows[i + 1].ppid === me;
      if (me === 1 && S.forest !== 'u') tree(i++, level, more);
      else tree(i++, level + 1, more);
      if (!more) break;
    }
    prefix.length = level;
  };
  for (let i = n - 1; i >= 0; i--) {
    if (rows.some((r) => r.tgid === rows[i].ppid)) continue;
    tree(i, 0, false);
  }
  S.prefix = '';
}
