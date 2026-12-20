---
title: 类的生命周期：从字节流到可用的类
section: 类加载机制
order: 10
description: 加载、链接、初始化三个阶段各做什么，以及哪些操作会触发初始化。
published: false
---

本文基于 **JDK 25 LTS** 的 HotSpot。文中输出来自本机 `java 17.0.17` 实测，行为在 25 上一致——类初始化的触发规则从 JDK 8 到 27 没有改过。

## 五个阶段的边界

一个类从被使用到被回收，经历五个阶段：**加载、链接、初始化、使用、卸载**。链接内部又分验证、准备、解析三步。

![类的加载过程总览](/imgs/jvm/class-loading-process/1606047042868.png)

```mermaid
flowchart LR
    A[加载] --> B[验证] --> C[准备] --> D[解析] --> E[初始化] --> F[使用] --> G[卸载]
```

![五个阶段](/imgs/jvm/class-loading-process/v2-cdf77f0699b6f09fc2326a43b35356a3_720w.jpg)

顺序固定，但**执行时机不是**：解析可以推迟到首次使用，初始化只在"第一次主动使用"时发生。

## 过程一：Loading（加载）

**加载，简言之就是把 Java 类的字节码文件加载到内存，并在内存中构建出 Java 类的原型——类模板对象。**

所谓类模板对象，就是 Java 类在 JVM 内存中的一个快照。虚拟机会把从字节码文件解析出的常量池、类字段、类方法等信息存进这个模板，这样运行期便能通过模板获取类中的任意信息，遍历成员变量，调用方法。

反射机制就建立在这个基础之上。如果虚拟机没有把类的声明信息存起来，运行期就无法反射。

### 加载完成的三件事

1. 通过类的全限定名，获取类的二进制数据流。
2. 解析二进制数据流为方法区内的数据结构（Java 类模型）。
3. 创建 `java.lang.Class` 类的实例，作为方法区中这个类各种数据的访问入口。

### 二进制流的获取方式

只要读取的字节码符合 JVM 规范即可，来源不限：

- 从文件系统读入一个 `.class` 文件（最常见）。
- 读入 jar、zip 等归档包，提取类文件。
- 读取事先存放在数据库中的类的二进制数据。
- 通过 HTTP 之类的协议从网络加载。
- 运行时生成一段 Class 的二进制信息。

如果输入数据不是 ClassFile 结构，会抛 `ClassFormatError`。

### 类模型与 Class 实例的位置

- **类模型**：加载的类在 JVM 中创建相应的类结构，存储在方法区（JDK 8 以前是永久代，之后是元空间）。
- **Class 实例**：`.class` 文件加载进元空间后，会在**堆**中创建一个 `java.lang.Class` 对象，用来封装类位于方法区内的数据结构。每个类对应一个 `Class` 对象。

![类模型与 Class 实例](/imgs/jvm/class-loading-process/v2-6f1e5febeacd2322252779aaf5167c42_720w.jpg)

`Class` 类的构造方法是私有的，只有 JVM 能创建。`java.lang.Class` 实例是访问类型元数据的接口，也是反射的入口——通过它提供的接口，能获得目标类所关联的 `.class` 文件中的方法、字段等信息。

```java
public static void main(String[] args) {
    try {
        Class clazz = Class.forName("java.lang.String");
        Method[] ms = clazz.getDeclaredMethods();
        for (Method m : ms) {
            String mod = Modifier.toString(m.getModifiers());
            System.out.print(mod + " ");
            String returnType = m.getReturnType().getSimpleName();
            System.out.print(returnType + " ");
            System.out.print(m.getName() + "(");
            Class<?>[] ps = m.getParameterTypes();
            if (ps.length == 0) System.out.print(')');
            for (int i = 0; i < ps.length; i++) {
                char end = (i == ps.length - 1) ? ')' : ',';
                System.out.print(ps[i].getSimpleName() + end);
            }
            System.out.println();
        }
    } catch (ClassNotFoundException e) {
        e.printStackTrace();
    }
}
```

输出是 `String` 的全部方法签名，从 `public boolean equals(Object)` 到 `public String trim()`。这段代码能成立，靠的就是"类模型在方法区、`Class` 对象在堆"这个结构。

### 数组类的加载

数组类的情况特殊：**数组类本身不由类加载器创建**，而是 JVM 在运行时根据需要直接创建，但元素类型仍要依靠类加载器。过程是：

1. 如果元素类型是引用类型，遵循定义的加载过程递归加载和创建元素类型。
2. JVM 使用指定的元素类型和数组维度创建新的数组类。

所以 `int[]` 的加载器是 `null`（基本类型没有加载器），`String[]` 的加载器与 `String` 一致（也是 `null`，因为 `String` 由启动类加载器加载）。

## 过程二：Linking（链接）

### 环节一：验证（Verification）

验证确保字节码不会让虚拟机崩溃。四类检查由浅入深：

![验证阶段](/imgs/jvm/class-loading-process/v2-a2febedc70a398a3cee44b3a4b35ad13_720w.jpg)

- **文件格式验证**：魔数、版本号、常量池 tag 是否合法。通过后字节流才被允许进入方法区。
- **元数据验证**：有没有父类、有没有继承 `final` 类、抽象方法是否都实现了。
- **字节码验证**：最复杂的一层，检查指令操作数类型是否匹配、跳转目标是否落在方法内、栈深度是否一致。JDK 6 起有 `StackMapTable` 后，这一层从"数据流推导"变成"线性校验"。
- **符号引用验证**：确认引用的类、字段、方法确实存在且可访问。

验证失败抛 `VerifyError`，通常是字节码被工具改坏，或者编译器和虚拟机版本不匹配。

### 环节二：准备（Preparation）

准备阶段为**静态变量**分配内存并赋**零值**，不是赋源码里写的初始值。

![准备阶段](/imgs/jvm/class-loading-process/v2-9181b12634137815cf698891c25c64ae_720w.jpg)

```java
public class HelloApp {
    private static int a = 1;
}
```

`a` 在准备阶段是 `0`，到初始化阶段才变成 `1`。零值按类型固定：

| 类型 | 零值 |
| --- | --- |
| `int` / `short` / `byte` | 0 |
| `long` | 0L |
| `float` / `double` | 0.0f / 0.0d |
| `char` | `'\u0000'` |
| `boolean` | false |
| 引用类型 | null |

**例外是 `static final` 的编译期常量**：值在编译期就能确定的，编译器生成 `ConstantValue` 属性，准备阶段直接赋真值。

### 环节三：解析（Resolution）

解析把常量池里的符号引用换成指向内存的直接引用。

![解析阶段](/imgs/jvm/class-loading-process/v2-39944c1ebb559eca691ac53664c8972d_720w.jpg)

它可以发生在初始化之前，也可以推迟到某条指令第一次执行时——规范只要求"在使用前完成"。唯一强制例外是 `invokedynamic`：它的解析必须在首次执行该指令时完成，因为调用目标由引导方法动态决定。

## 过程三：Initialization（初始化）

初始化阶段**为类的静态变量赋予正确的初始值**。

类的初始化是类装载的最后一个阶段。前面的步骤都没问题，类才能顺利装载到系统中，**此时才开始执行 Java 字节码**——也就是说，到了初始化阶段，才真正开始执行类中定义的 Java 程序代码。

初始化阶段的重要工作是执行类的初始化方法 `<clinit>`：

- 该方法**仅能由 Java 编译器生成并由 JVM 调用**，开发者无法自定义同名方法，也无法在程序中直接调用。
- 它由类静态成员的赋值语句和 `static` 语句块合并产生，按**源码顺序**排列。

```java
static int a = 1;
static { a = 2; }
static int b = a;
```

`<clinit>` 里依次是 `a = 1`、`a = 2`、`b = a`，所以 `b` 是 2。如果把 `static int b = a;` 写到静态块之前，`b` 就是 1——顺序真的按源码来。

### 哪些类不生成 `<clinit>`

- 类中没有声明任何类变量，也没有静态代码块。
- 声明了类变量，但没有明确的初始化语句和静态代码块。
- 类中包含 `static final` 修饰的基本数据类型字段，且初始化语句是编译时常量表达式。

```java
public class InitializationTest1 {
    public int num = 1;                     // 非静态字段，不生成
    public static int num1;                 // 静态但无显式赋值，不生成
    public static final int num2 = 1;       // 编译期常量，不生成
}
```

### static 与 final 的搭配：到底在哪个阶段赋值

这是初始化阶段最容易混的一处。`static final` 字段的显式赋值，可能发生在**链接的准备环节**，也可能发生在**初始化的 `<clinit>`**：

```java
public class InitializationTest2 {
    public static int a = 1;                                        // <clinit>
    public static final int INT_CONSTANT = 10;                      // 准备环节

    public static final Integer INTEGER_CONSTANT1 = Integer.valueOf(100); // <clinit>
    public static Integer INTEGER_CONSTANT2 = Integer.valueOf(1000);       // <clinit>

    public static final String s0 = "helloworld0";                  // 准备环节
    public static final String s1 = new String("helloworld1");      // <clinit>
}
```

判定规则一句话：**`static final` 修饰、显式赋值不涉及方法或构造器调用、类型是基本数据类型或 String 字面量，就在准备环节赋值；其余都在 `<clinit>` 里赋值**。

`INTEGER_CONSTANT1` 看着是 final，但值来自 `Integer.valueOf(100)` 这个方法调用，只能等到初始化阶段执行。

### `<clinit>` 的线程安全性

虚拟机会在内部确保类初始化的多线程安全：**多个线程同时初始化一个类时，只有一个线程执行 `<clinit>`，其他线程阻塞等待**，直到活动线程执行完毕。

如果之前的线程成功加载了类，等在队列里的线程就不会再执行 `<clinit>`，需要使用时虚拟机直接返回已准备好的信息。

正因为这把锁，**如果 `<clinit>` 里有耗时很长的操作，就可能造成多个线程阻塞，甚至死锁**。而且这种死锁很难发现，因为看起来没有可用的锁信息。

```java
class StaticA {
    static {
        try { Thread.sleep(1000); } catch (InterruptedException e) {}
        try { Class.forName("com.atguigu.java1.StaticB"); } catch (ClassNotFoundException e) {}
        System.out.println("StaticA init OK");
    }
}

class StaticB {
    static {
        try { Thread.sleep(1000); } catch (InterruptedException e) {}
        try { Class.forName("com.atguigu.java1.StaticA"); } catch (ClassNotFoundException e) {}
        System.out.println("StaticB init OK");
    }
}

public class StaticDeadLockMain extends Thread {
    private char flag;

    public StaticDeadLockMain(char flag) {
        this.flag = flag;
        this.setName("Thread" + flag);
    }

    @Override
    public void run() {
        try {
            Class.forName("com.atguigu.java1.Static" + flag);
        } catch (ClassNotFoundException e) {
            e.printStackTrace();
        }
        System.out.println(getName() + " over");
    }

    public static void main(String[] args) throws InterruptedException {
        StaticDeadLockMain loadA = new StaticDeadLockMain('A');
        loadA.start();
        StaticDeadLockMain loadB = new StaticDeadLockMain('B');
        loadB.start();
    }
}
```

线程 A 初始化 `StaticA` 时等 `StaticB` 的锁，线程 B 初始化 `StaticB` 时等 `StaticA` 的锁。`jstack` 里看到的线程状态是 `BLOCKED`，栈顶是 `<clinit>`——看到这种堆栈，该去查静态初始化的循环依赖，而不是怀疑锁代码。

## 主动使用与被动使用

Java 程序对类的使用分两种。**主动使用**触发初始化，规范列了七种：

1. 创建类的实例：`new`、反射、克隆、反序列化。
2. 调用类的静态方法（`invokestatic`）。
3. 读写类的静态字段（非编译期常量）。
4. 反射：`Class.forName("X")`。
5. 初始化一个类的子类（会连带初始化父类）。
6. 虚拟机启动时的主类。
7. `MethodHandle` 解析到 `REF_getStatic`、`REF_putStatic`、`REF_invokeStatic` 时。

除此之外都是被动使用，不触发初始化。下面这段代码把边界测了一遍：

```java
public class InitDemo {
    static class Parent {
        static { System.out.println("Parent <clinit>"); }
        static int value = 10;
        static final int CONST = 100;
    }

    static class Child extends Parent {
        static { System.out.println("Child <clinit>"); }
    }

    public static void main(String[] args) throws Exception {
        System.out.println("1. child reads parent static field -> " + Child.value);
        System.out.println("2. compile-time constant -> " + Child.CONST);
        Child[] arr = new Child[2];
        System.out.println("3. array declaration -> " + arr.length);
        System.out.println("4. new instance");
        new Child();
        System.out.println("5. loadClass");
        ClassLoader.getSystemClassLoader().loadClass("LateInit");
        System.out.println("6. Class.forName");
        Class.forName("LateInit");
    }
}
```

<div class="run-result">
<p>运行结果</p>
<pre><code>Parent &lt;clinit&gt;
1. child reads parent static field -&gt; 10
2. compile-time constant -&gt; 100
3. array declaration -&gt; 2
4. new instance
Child &lt;clinit&gt;
5. loadClass
6. Class.forName
LateInit &lt;clinit&gt;</code></pre>
</div>

逐行对：

- `Parent <clinit>` 在第一行，因为它在计算 `Child.value` 这个参数时触发，早于 `println` 真正输出。**通过子类访问父类静态字段，只初始化父类，不初始化子类**——最经典的被动引用。
- 第 2 行没有任何 `<clinit>` 输出。`CONST` 是编译期常量，值被直接内联进 `InitDemo` 的常量池，运行时根本没有访问 `Parent`。这是工程里一个真坑：**改了常量值，所有引用它的类都要重新编译**，否则用的还是旧值。
- 第 3 行没有输出。`new Child[2]` 只创建数组对象，不初始化 `Child`。
- 第 4 行之后才出现 `Child <clinit>`，因为 `new` 是主动使用。`Parent` 没有再打印，它已经初始化过了。
- 第 5 行 `loadClass` 没有输出，第 6 行 `Class.forName` 才有——`forName` 默认执行初始化，`loadClass` 不执行。

## 过程四：Using（使用）

类的使用阶段就是正常调用：创建实例、调用方法、访问字段。这一阶段没有额外的虚拟机步骤，所有准备工作在前三个阶段已经完成。

## 过程五：Unloading（卸载）

![卸载](/imgs/jvm/class-loading-process/1606288121053.png)

类卸载的条件是三件事同时成立：

1. 该类的所有实例已被回收。
2. 对应的 `Class` 对象没有被引用。
3. **加载它的类加载器已被回收**。

第三条是真正的门槛。启动类加载器加载的类（`Object`、`String`）永远不会卸载；应用类加载器加载的类在正常 JVM 生命周期里也基本不卸载；只有自定义加载器加载的类，在加载器被回收后才有机会卸载。

### 回顾：方法区的垃圾回收

方法区的回收主要两部分：**废弃的常量**和**不再使用的类**。

废弃常量包括常量池中没有被任何地方引用的字面量和符号引用。不再使用的类则要满足上面三个条件，虚拟机还提供了 `-Xnoclassgc` 参数关闭类卸载。

## 这一篇的结论

- 五个阶段顺序固定，但解析与初始化的时机是懒的。
- 加载做三件事：拿字节流、建方法区的类模型、在堆里建 `Class` 对象。
- 准备阶段赋零值，`static final` 编译期常量是唯一例外。
- `<clinit>` 按源码顺序合并静态赋值与静态块，父类先执行，且由虚拟机保证线程安全；写不好会死锁。
- 通过子类访问父类静态字段、声明数组、引用编译期常量都不触发初始化。
- `Class.forName` 触发初始化，`loadClass` 不触发。
- 类卸载的前提是加载器先被回收，所以启动类加载器加载的类永不卸载。
