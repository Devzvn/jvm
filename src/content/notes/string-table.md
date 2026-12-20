---
title: StringTable：字符串常量池的行为
section: 运行时数据区
order: 22
description: 不可变性的三种表现、拼接在 JDK 9 前后的两套实现、intern 的四种结果组合，以及池的回收与去重。
published: false
---

字符串是 Java 里最特殊的对象：它有编译期常量、有全局池、有 `intern()` 这种手动入池的接口，还有 JDK 9 的紧凑字符串改造。围绕它的判断题多，是因为它的行为不能靠“对象都在堆里”一条规则推出来。

本文基于 **JDK 25 LTS** 的 HotSpot。`intern()` 行为、拼接线、`StringTableSize` 性能对比与桶统计为本机 `java 17.0.17` 实测；JDK 8 的 `StringBuilder` 拼接链路标注为历史实现。

## String 的结构与不可变性

`String` 声明为 `final`，不可被继承；实现了 `Serializable`（可序列化）和 `Comparable`（可比较大小）。

内部存储变过一次：

```java
// JDK 8 及以前
private final char[] value;

// JDK 9 起
private final byte[] value;
private final byte coder;    // LATIN1 = 0, UTF16 = 1
```

**为什么 JDK 9 要改？** JEP 254 的动机说得很直白：字符串是堆占用的主要组成部分，而大多数字符串只含 Latin-1 字符，用 2 字节存 1 字节就能表示的字符，一半空间是浪费的。改成 `byte[]` + 编码标记后，纯 Latin-1 内容按单字节存，含中文等字符时才切到 UTF-16。

`StringBuilder`、`StringBuffer` 也同步做了这个改造。

**不可变性**体现在三件事上，每件都产生新对象：

```java
String s1 = "abc";
String s2 = "abc";
System.out.println(s1 == s2);   // true，字面量共享

s1 = "hello";                   // 重新赋值：新对象
System.out.println(s1 == s2);   // false
System.out.println(s1);         // hello
System.out.println(s2);         // abc

String t1 = "abc";
String t2 = "abc";
t2 += "def";                    // 连接：新对象
System.out.println(t1);         // abc
System.out.println(t2);         // abcdef
System.out.println(t1 == t2);   // false

String r1 = "abc";
String r2 = r1.replace('a', 'm');  // 替换：新对象
System.out.println(r1);         // abc
System.out.println(r2);         // mbc
System.out.println(r1 == r2);   // false
```

<div class="run-result">
<p>运行结果</p>
<pre><code>true
false
hello
abc
abc
abcdef
false
abc
mbc
false</code></pre>
</div>

`String` 的每个“修改”方法都返回新对象，原对象一个字节都不变。这就是为什么循环里用 `+` 拼接会不断产生垃圾。

### 一道传参题

```java
public class StringExer {
    String str = new String("good");
    char[] ch = {'t', 'e', 's', 't'};

    public void change(String str, char[] ch) {
        str = "test ok";
        ch[0] = 'b';
    }

    public static void main(String[] args) {
        StringExer ex = new StringExer();
        ex.change(ex.str, ex.ch);
        System.out.println(ex.str);   // good
        System.out.println(ex.ch);    // best
    }
}
```

输出 `good` 和 `best`。原因是 Java 只有值传递：

- `str` 参数拿到的是引用的副本，方法里 `str = "test ok"` 只改了副本，不影响成员变量。
- `ch` 参数拿到的也是引用副本，但 `ch[0] = 'b'` 是通过引用修改**数组对象本身**，改的是同一块内存。

所以“String 传进方法改不了，数组能改”——不是 String 特殊，是 String 不可变、数组可变。

## 字符串放在哪

Java 里 8 种基本类型都有常量池，`String` 的池比较特殊，有两种使用方式：

- 双引号声明的字面量直接进池。
- 非字面量对象可以调 `intern()` 进池。

位置变过一次：

| 版本 | 字符串常量池位置 |
| --- | --- |
| JDK 6 及以前 | 永久代 |
| JDK 7 起 | Java 堆 |

![JDK 6：字符串常量池在方法区（永久代）](/imgs/jvm/string-table/v2-69495c161d2b67f8f94d45a23c17b5b5_720w.jpg)

![JDK 7 起：字符串常量池搬到堆里](/imgs/jvm/string-table/v2-573dd076b2e78d0737b08d4987479c6b_720w.jpg)

搬迁的原因有两条：永久代默认比较小，且回收频率低（只在 Full GC 时清理）。字符串创建量大、更新频繁，放在那里会长期占着内存。搬到堆里之后，Young GC 就能回收没人用的字符串。

原稿用一个小堆实验验证位置：

```java
// -Xms6m -Xmx6m -XX:MaxMetaspaceSize=6m
Set<String> set = new HashSet<>();
short i = 0;
while (true) set.add(String.valueOf(i++).intern());
```

`short` 的取值范围内（三万多）就足以把 6MB 的堆或永久代撑爆。在哪一边先 OOM，就说明池在哪一边：JDK 6 报 `PermGen space`，JDK 8 报 `Java heap space`。

### 字符串在栈和堆里的样子

把原稿那个 `Memory` 例子拆开看最清楚：

```java
public class Memory {
    public static void main(String[] args) {
        int i = 1;
        Object obj = new Object();
        Memory mem = new Memory();
        mem.foo(obj);
    }

    private void foo(Object param) {
        String str = param.toString();     // 这一行产生池里的字符串
        System.out.println(str);
    }
}
```

`param.toString()` 生成的 `String` 对象在堆里，但它的内容登记进了 `String Pool`；`foo` 的栈帧里只放一个指向池中条目的引用：

![字符串创建后进 String Pool，栈帧里只留引用](/imgs/jvm/string-table/image-20201029193305775.png)

这也解释了为什么“字符串对象在堆、字面量在池”两句话都对：**对象实体在堆，池是这张表的名字**。

字面量之间是共享的：相同内容的字面量指向同一个实例。

```java
String a = "1";
String b = "1";
System.out.println(a == b);                        // true
System.out.println(System.identityHashCode(a));    // 两次输出相同
System.out.println(System.identityHashCode(b));
```

规范要求完全相同的字面量指向同一个 `String` 实例，所以 `"1"` 在池里只会有一份。连续打印 `"1"` 到 `"10"` 两遍，第二遍不会新增池条目。

## 拼接：三套实现，按版本分

规则可以压缩成一张表：

| 写法 | 结果 | 位置 |
| --- | --- | --- |
| 常量 + 常量（`"a" + "b"`） | 编译期折叠成一个字面量 | 池 |
| `final` 变量 + 常量 | 编译期折叠（`final` 变量视作常量） | 池 |
| 变量 + 任何东西 | 运行期拼接，产生新对象 | 堆 |
| 拼接后 `.intern()` | 返回池中引用 | 池 |

实测：

```java
final String f1 = "a";
final String f2 = "b";
String f3 = "ab";
String f4 = f1 + f2;
System.out.println(f3 == f4);   // true

String v1 = "a";
String v2 = "b";
String v3 = "ab";
System.out.println(v3 == (v1 + v2));   // false
```

`f1`、`f2` 被 `final` 修饰，编译期就是常量，`f1 + f2` 直接被折叠成 `"ab"`，和 `f3` 指向同一份。`v1`、`v2` 是普通变量，运行期才拼，结果在堆上，所以是 `false`。

**这也是“能用 final 就用 final”的一个实际理由**——它能让编译器提前算完。

### 底层实现换过两次

**JDK 5 之前**：`StringBuffer`（线程安全，慢）。

**JDK 5 到 JDK 8**：`StringBuilder`。`s1 + s2` 展开成四步：

![JDK 8 的拼接底层：每次 + 都新建一个 StringBuilder](/imgs/jvm/string-table/image-20201029194840259.png)

```java
StringBuilder s = new StringBuilder();
s.append(s1);
s.append(s2);
s.toString();        // 约等于 new String("ab")
```

**JDK 9 起**：`invokedynamic` + `StringConcatFactory.makeConcatWithConstants`。实测字节码：

<div class="run-result">
<p>运行结果</p>
<pre><code>0: new           #7      // class java/lang/String
3: dup
4: ldc           #9      // String a
6: invokespecial #11     // String.&lt;init&gt;
9: astore_1
10: new          #7      // class java/lang/String
13: dup
14: ldc          #14     // String b
16: invokespecial #11
19: invokedynamic #18, 0 // InvokeDynamic #0:makeConcatWithConstants</code></pre>
</div>

没有 `StringBuilder`，拼接点直接是一条 `invokedynamic`，配方里用 `\u0001` 当占位符。好处是拼接策略可以替换，而且 JIT 能把整个拼接内联优化。

三种实现的取舍：

| | String | StringBuffer | StringBuilder |
| --- | --- | --- | --- |
| 可变性 | 不可变，每次操作产生新对象 | 可变 | 可变 |
| 线程安全 | 是（不可变天然安全） | 是（方法加同步） | 否 |
| 性能 | 循环拼接时最差 | 中 | 最好 |
| 适用 | 少量、常量拼接 | 多线程拼接 | 单线程拼接 |

### 拼接与 append 的性能差距

同一台机器，10 万次追加：

```java
static void plus(int n) {
    String src = "";
    for (int i = 0; i < n; i++) src = src + "a";
}

static void append(int n) {
    StringBuilder src = new StringBuilder();
    for (int i = 0; i < n; i++) src.append("a");
}
```

<div class="run-result">
<p>运行结果</p>
<pre><code>plus   = 402 ms
append = 3 ms</code></pre>
</div>

差距在两个地方：

- `plus` 每轮都新建一个 `StringBuilder`（JDK 8）或走一次 `invokedynamic` 拼接（JDK 9+），再产生一个新 `String`；`append` 从头到尾只有一个 `StringBuilder`。
- 前者产生 O(n) 个临时对象，GC 压力大；后者只在扩容时复制数组。

改进空间：`StringBuilder` 无参构造默认容量 16，扩容要复制。**能预估长度就用带容量的构造器**：

```java
StringBuilder sb = new StringBuilder(highLevel);
```

原稿在旧机器上测的是 4005ms vs 7ms，结论一致；绝对值差异来自机器和 JDK 版本。

## intern 的语义

`intern()` 是一个 `native` 方法。契约是：

- 池里已有 `equals` 相等的字符串 → 返回池中那个。
- 池里没有 → 把当前对象放进池，返回它（JDK 7+ 存的是堆中对象的引用，不复制内容）。

JDK 6 与 JDK 7 的差别就在“复制还是引用”：

| 版本 | 池里没有时 | 结果 |
| --- | --- | --- |
| JDK 6 | 在永久代复制一份 | `s.intern() != s` |
| JDK 7+ | 登记堆中对象的引用 | 池里没有时 `s.intern() == s` |

保证一个变量指向池中数据的两种写法：

```java
String s1 = "shkstart";                        // 字面量
String s2 = new String("shkstart").intern();   // 手动入池
```

![intern()：池里没有就登记，有就返回已有条目](/imgs/jvm/string-table/image-20201029200857823.png)

JDK 6 的做法是“复制一份到永久代”，所以 `s.intern() != s`：

![JDK 6 下 intern 前后的内存关系：永久代里另存一份](/imgs/jvm/string-table/v2-7bf713dace1b38e0531a7bcf4c62b449_720w.jpg)

JDK 7 起改成“登记堆中对象的引用”，池里没有时 `s.intern() == s`：

![JDK 7 下 intern 前后的内存关系：池里登记的是堆对象引用](/imgs/jvm/string-table/v2-63946c27ebbcc753ae9100e2fa54c3c9_720w.jpg)

### 四种结果组合

```java
String s = new String("1");
s.intern();
String s2 = "1";
System.out.println(s == s2);      // false
```

`new String("1")` 在堆上，`"1"` 在池里，`intern()` 只是确认池里已有，返回值被丢弃，`s` 不变。

```java
String s3 = new String("1") + new String("1");
s3.intern();
String s4 = "11";
System.out.println(s3 == s4);     // true
```

`s3` 是堆上的 `"11"`，池里此时没有 `"11"`，`intern()` 把 `s3` 的引用登记进去，`s4` 从池里取到的就是它。

```java
System.out.println(new String("1").intern() == "1");   // true
```

`intern()` 的返回值就是池里的引用。

```java
String x = "ab";                              // 池里先有 "ab"
String s = new String("a") + new String("b");
String s2 = s.intern();                       // 池里已有，返回池中引用
System.out.println(s2 == "ab");               // true
System.out.println(s == "ab");                // false
```

最后这组要注意：因为第一行已经把 `"ab"` 放进池子，`intern()` 不会登记 `s`，所以 `s` 仍然是堆上那个。**很多资料把这一组写成 JDK 8 下两个 `true`，是错的**——实测（JDK 17，JIT 与 `-Xint` 均一致）是 `true` / `false`。

不带 `x` 那一行时结果才不同：

```java
String a1 = new String("a") + new String("b");
a1.intern();
String a2 = "ab";
System.out.println(a1 == a2);     // true（JDK 7+）；JDK 6 为 false
```

原稿把这几种组合逐个画了内存图，顺着看一遍比背结论可靠。先是“堆上一个 `"ab"`，池里另一个 `"ab"`，`intern()` 复制一份进池”的情形（JDK 6 的语义）：

![组合一：堆中的 ab 与池中的 ab 是两个对象](/imgs/jvm/string-table/image-20201029203703337.png)

![组合一：s2 指向池，s 仍指向堆](/imgs/jvm/string-table/image-20201029203922189.png)

换成 JDK 7 的语义，`intern()` 不再复制，只把堆对象的引用登记进池：

![组合二：intern 登记引用，池中条目指向堆对象](/imgs/jvm/string-table/image-20201029204345328.png)

![组合二：s3 与 s4 指向同一个对象](/imgs/jvm/string-table/image-20201029204516442.png)

接着是最容易记混的一组——池里先有 `"ab"` 时，`intern()` 不再登记新对象：

![组合三：池里已有 ab，intern 返回池中引用](/imgs/jvm/string-table/image-20201029204732434.png)

![组合三：s2 == "ab" 为 true，s == "ab" 为 false](/imgs/jvm/string-table/image-20201029204717636.png)

![组合三：两个引用分别落在池和堆](/imgs/jvm/string-table/image-20201029204703857.png)

如果去掉那行 `String x = "ab";`，池里原本没有，结果就反过来：

![组合四：池里原本没有 ab](/imgs/jvm/string-table/image-20201029204937097.png)

![组合四：intern 登记后 a1 与 a2 相同](/imgs/jvm/string-table/image-20201029205240209.png)

`new String("1")` 这一类不经过拼接，只有“堆上一个、池里一个”，`intern()` 的返回值往往被丢弃：

![new String("1") 与字面量 "1" 的关系](/imgs/jvm/string-table/image-20201029204744793.png)

![只调 intern 不接返回值，s 仍然是堆对象](/imgs/jvm/string-table/image-20201029204800422.png)

![把 intern 的返回值接住才会指向池](/imgs/jvm/string-table/image-20201029204825195.png)

![四种组合的结论汇总](/imgs/jvm/string-table/image-20201029204950112.png)

![整体对照：什么时候 == 为 true](/imgs/jvm/string-table/v2-96715b1894feed27a399e0290fcb85ef_720w.jpg)

### new String 会创建几个对象

```java
String str = new String("ab");
```

<div class="run-result">
<p>运行结果</p>
<pre><code>0: new           #2      // class java/lang/String
3: dup
4: ldc           #3      // String ab
6: invokespecial #4      // String.&lt;init&gt;
9: astore_1</code></pre>
</div>

两个对象：`ldc` 取的字面量（池里没有就先创建），以及 `new` 在堆上创建的那个。如果池里已有 `"ab"`，就只有堆上那一个。

```java
String str = new String("a") + new String("b");
```

JDK 8 的链路（StringBuilder）算出来是 6 个：`StringBuilder`、`new String("a")`、池中 `"a"`、`new String("b")`、池中 `"b"`、`toString()` 产生的 `new String("ab")`。注意最后这个不会进池。

JDK 9+ 实测字节码里没有 `StringBuilder`，所以是 5 个：两个池中字面量、两个 `new String`、一个拼接结果。**按版本数，别照搬旧答案。**

## intern 的空间收益

原稿的实验是 1000 万个字符串，内容只在 1 到 10 之间循环：

```java
static final int MAX = 10_000_000;
static final String[] arr = new String[MAX];
Integer[] data = {1,2,3,4,5,6,7,8,9,10};
for (int i = 0; i < MAX; i++) {
    String s = new String(String.valueOf(data[i % data.length]));
    arr[i] = useIntern ? s.intern() : s;
}
```

在 256MB 堆上实测：

| 模式 | 结果 |
| --- | --- |
| 不 intern | 31 次 Young GC 后 `OutOfMemoryError: Java heap space` |
| 使用 intern | 4 次 Young GC，503 ms 完成 |

不 intern 时数组里握着 1000 万个不同的 `String`，每个还要带一个 `byte[]`；intern 之后 1000 万个槽位指向池里那 10 个，堆占用从几百 MB 降到几乎为零。

![1000 万次分配的实测：intern 前后耗时与 GC 次数](/imgs/jvm/string-table/image-20201117203920579.png)

所以大量重复字符串的场景（地区名、状态码、枚举文本）用 `intern()` 确实省内存。前提是**重复率高**，如果内容几乎不重复，`intern` 只是把对象搬进池里，白付哈希查找的成本。

## StringTable 的回收

池里的字符串不是永久存活。`StringTable` 只是一个查找表，不是 GC 根；池里的字符串如果没有被任何地方引用，GC 会把它从表里清掉。

实测：15MB 堆，连续 intern 200 万个不同的字符串。

```java
while (i < 2_000_000) {
    String s = String.valueOf(i++).intern();
    if (keep) set.add(s);      // keep 模式把引用留住
}
```

| 模式 | 结果 |
| --- | --- |
| 不保留引用 | 正常完成 200 万次，退出时表里只剩 89553 条（其余被 GC 清掉） |
| 保留引用（`Set` 全存） | `OutOfMemoryError: Java heap space` |

保留引用那次连 `catch` 里的字符串拼接都分配不出来，直接以未捕获异常退出——堆真的是一点余量都没有了。这也说明：**池的容量上限是堆，不是某个固定值**。

![不保留引用时，200 万条 intern 正常完成，退出时表里只剩八万多条](/imgs/jvm/string-table/image-20201117203644378.png)

![保留引用时堆被打满，String 对象与 byte 数组占满柱状图](/imgs/jvm/string-table/image-20201117203719271.png)

所以 `intern()` 不能当缓存：

```java
String key = (a + ":" + b).intern();   // 池没有淘汰策略
```

它没有容量控制，条目留不留完全看有没有别的强引用。要做缓存用 `ConcurrentHashMap` 加显式的容量上限。

## StringTable 的大小

池是一张固定大小的哈希表，默认 65536：

![StringTable 的大小用 StringTableSize 设置](/imgs/jvm/string-table/image-20231218182927020.png)

<div class="run-result">
<p>运行结果</p>
<pre><code>StringTableSize = 65536    {default}</code></pre>
</div>

表长决定 `intern()` 的速度：表小、冲突多、链长，每次查找都在链表上走。100 万个字符串实测：

| `-XX:StringTableSize` | 二次 intern 100 万次 | 实际桶数 | 平均桶长 |
| --- | --- | --- | --- |
| 1009 | 1844 ms | 32768 | 30.6 |
| 65536（默认） | 162 ms | 65536 | 15.3 |
| 1000003 | 72 ms | 1048576 | 0.96 |

差距 25 倍。注意第一行：**写的 1009 不等于实际桶数**，虚拟机把表长向上取整到 2 的幂，还有下限，实际是 32768。要看真实值加 `-XX:+PrintStringTableStatistics`：

![100 万次 intern 的耗时（ms 级输出）](/imgs/jvm/string-table/image-20201117203834455.png)

<div class="run-result">
<p>运行结果</p>
<pre><code>StringTable statistics:
Number of buckets       :     32768 =    262144 bytes, each 8
Number of entries       :   1002295 =  16036720 bytes, each 16
Number of literals      :   1002295 =  48191200 bytes, avg  48.000
Total footprint         :           =  64490064 bytes
Average bucket size     :    30.588
Maximum bucket size     :        78</code></pre>
</div>

桶加到 100 万时 footprint 从 64MB 涨到 72MB，多的 8MB 是桶数组本身（每个桶 8 字节）。**8MB 换 25 倍速度**，在大量 intern 的场景下很划算。

![一次运行结束时的 GC 与 StringTable statistics 全貌](/imgs/jvm/string-table/image-20201117203121824.png)

![同一份程序在压力下的桶数、条目数与平均桶长](/imgs/jvm/string-table/image-20201117203230441.png)

![桶数、平均桶长随表长变化的关系](/imgs/jvm/string-table/image-20201117203258358.png)

![MaxBucketSize 与冲突分布](/imgs/jvm/string-table/image-20201117203434994.png)

两个限制：`StringTableSize` 只在启动时生效，运行期不能改；表越大，每次 GC 扫描 `StringTable` 的成本也越高。

## G1 的字符串去重

注意这里的“重复”指**堆中对象**内容相同，不是池里的重复（池本身就不会重复）。

背景数据来自原稿引用的 Oracle 测试：堆存活数据里 `String` 对象约占 **25%**，其中约 **13.5%** 是重复的，`String` 平均长度 **45**。这套数据出自 JEP 192 的动机部分：

![JEP 192：G1 字符串去重的动机与数据](/imgs/jvm/string-table/image-20201029205738897.png)

G1 的去重机制：

1. GC 访问存活对象时，检查它是否是去重候选（按年龄筛选）。
2. 候选对象放进队列，后台线程处理。
3. 用一张 Hashtable 记录所有被 `String` 使用的 `byte[]`（旧版是 `char[]`）。
4. 发现相同内容的数组，就让 `String` 改指向已有数组，释放原来的数组；找不到就登记新数组。

结果：`==` 不变，`equals` 不变，只是底层数组共享，内存下降。

```bash
-XX:+UseStringDeduplication                     # 开启，默认关闭
-XX:+PrintStringDeduplicationStatistics         # 打印去重统计
-XX:StringDeduplicationAgeThreshold=3           # 候选年龄阈值，默认 3
```

要不要开，看 `jcmd <pid> GC.class_histogram` 里 `[B`（byte 数组）的占比。字符串内容占堆比例高、重复值多，收益明显；字符串很分散时，扫描的 CPU 成本可能超过收益。

## 结论

- 字面量在池里，`new String` 在堆上，两者地址不同；相同字面量共享同一个实例。
- 常量表达式和 `final` 变量参与拼接时在编译期折叠；变量参与时运行期拼接（JDK 9+ 走 `invokedynamic`）。
- `intern()` 只在池里没有该内容时才改变池；有则返回已有引用。这决定了四种判断题的结果。
- 池大小固定，默认 65536，`StringTableSize` 启动时决定；大量 intern 时调大收益明显。
- 池里的字符串会被 GC 回收，堆多小，池的有效容量就有多小，不能当缓存。
- 对象数量随版本变：JDK 8 的 `new String("a") + new String("b")` 是 6 个，JDK 9+ 是 5 个。
