package main

import (
	"fmt"
	"io/fs"
	"os"
	"syscall"
)

func directoryIdentity(path string, _ fs.FileInfo) (string, bool) {
	directory, err := os.Open(path)
	if err != nil {
		return "", false
	}
	defer directory.Close()
	var info syscall.ByHandleFileInformation
	if err := syscall.GetFileInformationByHandle(syscall.Handle(directory.Fd()), &info); err != nil ||
		info.FileAttributes&syscall.FILE_ATTRIBUTE_DIRECTORY == 0 {
		return "", false
	}
	index := uint64(info.FileIndexHigh)<<32 | uint64(info.FileIndexLow)
	if index == 0 {
		return "", false
	}
	return fmt.Sprintf("%d:%d", info.VolumeSerialNumber, index), true
}
